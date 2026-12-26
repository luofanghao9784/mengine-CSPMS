import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isDailyRecordSubType } from '../data/daily-records-catalog.ts';
import { findHazardUploadItem } from '../data/hazard-upload-items.ts';
import { findCompanyMemberPasswordResetTarget } from '../data/company-members.ts';
import { platformAdminScopeOf } from '../data/platform-scope.ts';
import { findUserById } from '../data/users.ts';
import { readProjectVerification, readResetMarker } from '../data/xiaomeng-verification.ts';
import { resolveProjectAccess, resolveTenantAccess } from '../permissions/resolve.ts';
import { scopeFromAccess } from '../permissions/scope.ts';
import type { Db } from '../data/db.ts';
import {
  businessPrompt, completeWorkflow, makePlan, manifest, modelTools, toolsFor, workflowCalls, workflowTool, workspaceSchema,
} from '../xiaomeng/tools.ts';
import { ERROR_CODES, buildErrorBody } from '../errors.ts';

const endpoints = {
  deepseek: 'https://api.deepseek.com/chat/completions',
  openai: 'https://api.openai.com/v1/chat/completions',
};

const chatPrompt = [
  '你是小梦，使用简洁的中文帮助用户。如果用户在闲聊、咨询或要求起草文字，直接回答，不调用工具。不要声称自己已经读取数据或执行操作。',
  '普通问题用纯文本回答。需要清单、对比表或非负数值比较图时，用 OpenUI 展示，先写一句说明，再另起一行输出一个 root 表达式。',
  'OpenUI 卡片只允许以下三种格式，参数使用 JSON 字符串、数组和数字。不要在卡片中输出代码围栏、变量、函数、工具调用或其他组件。',
  'root = Checklist("检查清单", ["第一项", "第二项"])',
  'root = Comparison("方案对比", ["项目", "方案甲", "方案乙"], [["工期", "3天", "5天"]])',
  'root = Bars("完成数量", "件", ["甲组", "乙组"], [12, 8])',
  '每个组件最多 20 项，对比表 2 到 6 列，各行与列数一致。图表标签和数值一一对应。没有数据时先询问用户，不编造实际数据。',
].join('\n');

const chatRequest = z.object({
  workspace: workspaceSchema.optional(),
  previous: z.object({
    id: z.string().regex(/^[a-z_0-9]{1,100}$/u),
    pending: z.boolean(),
    count: z.number().int().nonnegative().max(10000),
  }).strict().optional(),
  mode: z.literal('conversation').optional(),
  recordTab: z.object({ groupCode: z.string(), subType: z.string() }).strict()
    .refine((tab) => isDailyRecordSubType(tab.groupCode, tab.subType)).optional(),
  provider: z.enum(['deepseek', 'openai']),
  model: z.string().trim().regex(/^[\w.-]{1,100}$/u),
  apiKey: z.string().trim().min(12).max(512).regex(/^[!-~]+$/u),
  messages: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    content: z.string().trim().min(1).max(12000),
  }).strict()).min(1).max(21),
}).strict().refine(({ messages }) => messages.length % 2 === 1 && messages.every(
  (message, index) => message.role === (index % 2 ? 'assistant' : 'user'),
));

const verificationRequest = z.object({
  scope: z.enum(['platform', 'tenant', 'project']),
  workspaceId: z.uuid().optional(),
  operation: z.enum([
    'member_reset', 'platform_user_reset', 'contact_reset', 'platform_contact_reset',
    'instant_decide', 'record_upload', 'record_attachment_delete', 'hazard_upload', 'hazard_upload_delete',
    'archive_delete', 'records_delete', 'weekly_delete', 'monthly_delete',
  ]),
  ids: z.string().max(1850).transform((value) => value.split(',')).pipe(z.array(z.uuid()).min(1).max(50)),
  tenantId: z.uuid().optional(),
  partyId: z.uuid().optional(),
  uploadItem: z.string().max(100).optional(),
  type: z.enum(['owner', 'authority', 'contractor']).optional(),
}).strict().refine(({ ids, operation }) => ids.length === 1 ||
  ['records_delete', 'weekly_delete', 'monthly_delete'].includes(operation));

const completion = z.object({
  choices: z.array(z.object({
    message: z.object({
      content: z.string().trim().max(12000).nullish(),
      tool_calls: z.array(z.object({
        function: z.object({ name: z.string(), arguments: z.string().max(32000) }),
      })).nullish(),
    }),
  })).min(1),
});

export function registerXiaomengRoutes(app: FastifyInstance, db: Db | null): void {
  app.get('/xiaomeng/tools', {
    config: { access: { authenticated: true } },
  }, async (request, reply) => {
    const workspace = workspaceSchema.safeParse(request.query);
    if (!workspace.success) {
      return reply.code(400).send(buildErrorBody(ERROR_CODES.invalidRequest, '请选择公司、项目或平台', request.id));
    }
    const tools = db && request.session && await toolsFor(db, request.session.userId, workspace.data);
    if (!tools) {
      return reply.code(403).send(buildErrorBody(ERROR_CODES.forbidden, '无权访问此业务范围', request.id));
    }
    return reply.header('Cache-Control', 'no-store').send(manifest(tools));
  });

  // 只核对普通详情接口没有的结果，不能由模型指定读表、账号或代替业务授权。
  app.get('/xiaomeng/verification', {
    config: { access: { authenticated: true } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = verificationRequest.safeParse(request.query);
    const deny = () => reply.code(403).send(buildErrorBody(ERROR_CODES.forbidden, '无法核对这项业务', request.id));
    if (!parsed.success) {
      return reply.code(400).send(buildErrorBody(ERROR_CODES.invalidRequest, '回查参数不完整', request.id));
    }
    const { scope, workspaceId, operation, ids, tenantId, partyId, type } = parsed.data;
    const workspace = workspaceSchema.safeParse({ scope, ...(workspaceId && { id: workspaceId }) });
    if (!db || !request.session || !workspace.success) return deny();
    const userId = request.session.userId;
    const allowed = await toolsFor(db, userId, workspace.data);
    if (!allowed?.some((tool) => tool.kind === 'operation' && tool.id === operation)) return deny();
    if (workspace.data.scope === 'project') {
      const access = await resolveProjectAccess(db, userId, workspace.data.id);
      if (!access) return deny();
      const project = scopeFromAccess({ ...access, userId });
      if (project.kind !== 'project') return deny();
      const result = await readProjectVerification(db, project, operation, ids, userId,
        access.permissions.includes('project.record.update_any'));
      if (!result) return deny();
      if (operation === 'hazard_upload' && 'file' in result) {
        const item = findHazardUploadItem(parsed.data.uploadItem ?? '');
        return reply.send({ ...result, folderMatches: !!item && result.file?.folderCode === item.folderCode });
      }
      return reply.send(result);
    }
    const contact = operation === 'contact_reset' || operation === 'platform_contact_reset';
    const company = workspace.data.scope === 'tenant' ? workspace.data.id : tenantId;
    if (contact && (!partyId || !type || !company)) return deny();
    const account = contact && partyId && type && company ? { partyId, type, tenantId: company } : undefined;
    if (workspace.data.scope === 'tenant') {
      const access = await resolveTenantAccess(db, userId, workspace.data.id);
      if (!access || access.kind !== 'staff') return deny();
      const tenant = scopeFromAccess({ ...access, userId });
      if (tenant.kind !== 'tenant') return deny();
      if (operation === 'member_reset') {
        const target = await findCompanyMemberPasswordResetTarget(db, tenant, ids[0]!);
        if (!target || target.isOwner || target.userId === userId || !target.isActive ||
          target.hasOtherTenantMembership || target.isPlatformAdmin ||
          (target.roleCode === 'company_admin' && !access.isOwner)) return deny();
      }
      return reply.send(await readResetMarker(db, tenant, userId, ids[0]!, account));
    }
    const user = await findUserById(db, userId);
    const platform = user && platformAdminScopeOf(user);
    if (!platform) return deny();
    return reply.send(await readResetMarker(db, platform, userId, ids[0]!, account));
  });

  app.post('/xiaomeng/chat', {
    config: { access: { authenticated: true } },
    bodyLimit: 256 * 1024,
  }, async (request, reply) => {
    if (!request.session) {
      return reply.code(401).send(buildErrorBody(ERROR_CODES.unauthenticated, '请先登录', request.id));
    }
    const parsed = chatRequest.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send(buildErrorBody(ERROR_CODES.invalidRequest, '请检查模型设置和消息内容', request.id));
    }
    const { provider, model, apiKey, messages, workspace, mode, recordTab, previous } = parsed.data;
    if (recordTab && workspace?.scope !== 'project') {
      return reply.code(400).send(buildErrorBody(ERROR_CODES.invalidRequest, '请先选择记录所属的项目', request.id));
    }
    const tools = workspace && db && await toolsFor(db, request.session.userId, workspace);
    if (workspace && !tools?.length) {
      return reply.code(403).send(buildErrorBody(ERROR_CODES.forbidden, '当前范围没有可用工具', request.id));
    }
    const conversation = mode === 'conversation' || !workspace;
    if (!conversation && messages.length !== 1) {
      return reply.code(400).send(buildErrorBody(ERROR_CODES.invalidRequest, '请单独描述本次业务需求', request.id));
    }
    if (previous && (!conversation || !tools?.some((tool) => tool.id === previous.id))) {
      return reply.code(403).send(buildErrorBody(ERROR_CODES.forbidden, '上一步业务已不可用，请重新发起', request.id));
    }
    // 只计算用户明确分开的指令，不把表单描述中的普通逗号当成下一步。
    const lastText = messages.at(-1)!.content;
    const steps = conversation && tools ? lastText.split(
      /[，,。；;\n]\s*(?:再|接着|随后|然后|最后)\s*(?=(?:请|帮|把|查|看|打开|预览|下载|导出|生成|暂存|保存|提交|审批|退回|修改|更新|新增|添加|创建|删除|上传|列出|统计))/u,
    ) : [lastText];
    if (steps.length > 6) {
      return reply.code(400).send(buildErrorBody(ERROR_CODES.invalidRequest, '一次最多办理 6 步，请分开发送', request.id));
    }
    const workflow = conversation && !previous?.pending && tools &&
      (steps.length > 1 || /回查|(?:整理|汇总).{0,18}(?:周报|月报)|(?:查询|查找).{1,60}[，,。；;].{0,28}(?:修改|改成|暂存|填写|归档)/u.test(lastText));
    const prompt = [
      conversation ? chatPrompt : '',
      tools && workspace ? businessPrompt(tools, workspace.scope, recordTab, conversation, previous) : '当前没有业务范围，办理业务前请用户先进入对应页面。',
      steps.length > 1 ? `用户明确分了 ${steps.length} 步。请一次按原顺序完整返回所有调用，包含操作后的查询，不可省略。若有步骤无权限请用文字说明，暂不调用任何工具。` : '',
      workflow ? '多步计划必须只调用一次 prepare_workflow，把全部工具按顺序放到 steps 数组中。请在规划时就填好后续操作的已知参数。不能等待第一步查询结果。'
        + '每一步都是 {"name":"授权工具名","args":{}}，依赖前一步返回的编号不填。用户没有指定第几条时不要填 rowNumber。'
        + '修改工程施工进展时，形象进度必须写在 content.progressDescription。' : '',
    ].filter(Boolean).join('\n');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    reply.raw.once('close', cancel);
    const failed = (message: string) => reply.code(502).send(buildErrorBody(ERROR_CODES.internalError, message, request.id));
    try {
      // 不转发业务结果、文件、范围 ID 和会话凭据。工具定义只能来自权限过滤后的目录。
      const response = await fetch(endpoints[provider], {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(90000)]),
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          max_tokens: 2048,
          ...(tools ? { tools: workflow ? [workflowTool(tools)] : modelTools(tools, conversation) } : {}),
          messages: [
            { role: 'system', content: prompt },
            ...messages,
          ],
        }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 401 || response.status === 403) return failed('模型授权失败，请检查 API 密钥');
        if (response.status === 402 && provider === 'deepseek') {
          return failed('DeepSeek 账户余额不足，请充值或更换可用密钥。未执行本次指令。');
        }
        if (response.status === 429) return failed('模型请求受限，请检查额度或稍后重试');
        if (response.status >= 500) return failed(`模型服务暂时不可用（${response.status}），请稍后重试`);
        return failed(`模型请求失败（${response.status}），请检查模型名称或稍后重试`);
      }
      const result = completion.safeParse(await response.json());
      const message = result.success ? result.data.choices[0]?.message : undefined;
      if (message?.tool_calls?.length) {
        if (!tools || message.tool_calls.length > (conversation ? 6 : 1)) {
          return failed('本次步骤过多，请分步描述');
        }
        // 整组校验后再返回，不能在后续步骤越权时悄悄执行前半段。
        const calls = message.tool_calls.map((call) => call.function);
        const actions = workflow && calls.length === 1 && calls[0]?.name === 'prepare_workflow'
          ? workflowCalls(calls[0].arguments) : calls;
        if (!actions) return failed('流程步骤格式有误，未执行任何操作。');
        const selected = actions.map((call) => makePlan(tools, call, conversation, lastText));
        const valid = selected.filter((item) => item !== null);
        if (valid.length !== selected.length) return failed('包含不可用工具或无效参数，请重新描述');
        const plans = conversation && !previous?.pending ? completeWorkflow(tools, valid, lastText) : valid;
        if (!plans) return failed('当前账号无法办理本次完整流程，请检查权限或可选角色。');
        if (plans.length < steps.length) {
          return failed(`本次识别出 ${plans.length} 步，少于你描述的 ${steps.length} 步。尚未执行，请分步描述。`);
        }
        const [plan, ...nextPlans] = plans;
        return reply.header('Cache-Control', 'no-store').send({ plan, ...(nextPlans.length ? { nextPlans } : {}) });
      }
      const content = message?.content;
      if (!content) return failed('模型没有返回可显示的文字');
      return reply.header('Cache-Control', 'no-store').send({ content });
    } catch (error) {
      if (controller.signal.aborted) return;
      return failed(error instanceof Error && error.name === 'TimeoutError' ? '模型响应超时' : '连接模型失败，请稍后重试');
    } finally {
      reply.raw.off('close', cancel);
    }
  });
}
