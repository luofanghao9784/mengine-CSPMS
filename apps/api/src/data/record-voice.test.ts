import { afterEach, describe, expect, it, vi } from 'vitest';
import { recordVoiceRequest, suggestRecord } from '../routes/record-voice.ts';
import { DAILY_RECORD_GROUP_MODULES } from './daily-records-catalog.ts';
import { HAZARD_INSPECTION_ITEMS } from './daily-record-groups/inspection.ts';
import { voiceTemplate } from './record-voice.ts';

const form = { groupCode: 'inspection', subType: 'quality', recordDate: '2026-12-01' };
const text = '测试-三层钢筋间距过大，应立即整改';
const polishedText = '测试-三层钢筋间距偏大，要求立即整改。';
const completion = (result: unknown) => Response.json({
  choices: [{ message: { content: JSON.stringify(result) } }],
});
const audio = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(24)]).toString('base64');
const suggest = (source: { text: string } | { audio: string }) =>
  suggestRecord({ ...form, ...source }, new AbortController().signal);

function configure() {
  vi.stubEnv('RECORD_VOICE_ASR_URL', 'https://example.invalid/asr');
  vi.stubEnv('RECORD_VOICE_CHAT_URL', 'https://example.invalid/chat');
  vi.stubEnv('RECORD_VOICE_CHAT_MODEL', 'test-fake-chat');
  vi.stubEnv('RECORD_VOICE_ASR_MODEL', 'test-fake-asr');
  vi.stubEnv('RECORD_VOICE_CHAT_KEY', 'fake-test-key');
  vi.stubEnv('RECORD_VOICE_ASR_KEY', '');
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('每日记录语音填表', () => {
  it('全部 39 种记录均按各自字段生成指令，不能由模型更改关联、审批和记录日期', () => {
    const forms = DAILY_RECORD_GROUP_MODULES.flatMap(group => group.subTypes.map(item => [group.code, item.code, item.label] as const));
    expect(forms).toHaveLength(39);
    for (const [group, code, label] of forms) {
      const template = voiceTemplate(group, code);
      expect(template?.prompt).toContain('“' + label + '”');
      expect(template?.prompt).not.toMatch(/hazardId|contractFileId|idCard|phone|projectName|hazardLabel/u);
      expect(template?.extract({
        hazardId: 'fake', hazardLabel: '测试', projectName: '测试', contractFileId: 'fake', idCard: 'fake',
        status: 'approved', recordDate: '2026-12-01', notice: {}, fileIds: ['fake'], images: [], formatting: {},
      }, text)).toEqual({});
    }
    expect(voiceTemplate('construction', 'quality')).toBeUndefined();
  });

  it('按原表单检查文本长度、数值、选项、人员表列和勾选题', () => {
    expect(voiceTemplate('construction', 'environment')?.extract({ weatherOk: 'false', impactReason: ' 测试-暴雨停工 ' }, '测试-暴雨停工'))
      .toEqual({ weatherOk: false, impactReason: '测试-暴雨停工' });
    expect(voiceTemplate('construction', 'progress')?.extract({
      constructionPart: '测'.repeat(501), workName: '测试-工作', other: '测试',
      labor: [{ type: '测试-工种', count: '8' }], machines: [{ type: '测试-机械', count: -1 }],
    }, '测试-工作，测试-工种8人')).toEqual({ workName: '测试-工作', labor: [{ type: '测试-工种', count: 8 }] });
    expect(voiceTemplate('review', 'personnel_qualification')?.extract({
      personnel: [{ post: '测试-岗位', name: '测试-姓名', phone: 'fake', idCard: 'fake', certificateNo: 'fake' }],
    }, '测试-岗位 测试-姓名')).toEqual({ personnel: [{ post: '测试-岗位', name: '测试-姓名' }] });
    expect(voiceTemplate('meeting', 'topic')?.extract({ category: 'equipment', topic: '测试-进度', meetingAt: '2026-02-30T09:00' },
      '测试-进度，上午九点')).toEqual({ topic: '测试-进度' });
    const check = voiceTemplate('inspection', 'hazard');
    expect(check?.extract({ inspectionItems: { 3: '未在岗' } }, '测试-安全员未在岗'))
      .toEqual({ inspectionItems: [null, null, '未在岗', ...Array(13).fill(null)] });
    expect(check?.extract({ inspectionItems: { 3: '未整改' } }, text)).toEqual({});
  });

  it('不编造具体时间、姓名、提醒或款项，不把字段标题当作口述事实', () => {
    const meeting = voiceTemplate('meeting', 'regular');
    expect(meeting?.extract({
      meetingName: '测试-例会', host: '会议主持人', recorder: '测试-无依据的姓名', reminderContent: '需提醒事件内容',
      meetingAt: '2026-12-01T13:00', reminderTime: '2026-12-01T14:00',
    }, '测试-例会下午举行')).toEqual({ meetingName: '测试-例会' });
    expect(meeting?.extract({ meetingAt: '2026-12-01 09:00', reminderTime: '2026-12-01T09:00', session: '2' },
      '测试-第二次例会上午九点开')).toEqual({ meetingAt: '2026-12-01T09:00', session: 2 });
    expect(voiceTemplate('payment_claim', 'construction_payment')?.extract({
      actualPaidAmount: 1200, payableAmount: '9200', contractAmount: '200', paymentRatio: 120,
    }, '测试-本期已支付1,200元')).toEqual({ actualPaidAmount: '1200' });
  });

  it('一笔实付款不能当作申报、审计或总投资金额，未口述的意见不自动生成', () => {
    const payment = voiceTemplate('payment_claim', 'construction_payment');
    expect(payment?.extract({
      actualPaidAmount: 12000, payableAmount: 15000, declaredValue: 12000, totalInvestment: '500000',
      contractAmount: '500000', auditApprovedValue: 12000, supervisorApprovedValue: 12000, ownerAuditValue: 12000,
      supervisorOpinion: '测试-已审核，符合合同约定', notes: '未提及其他事项。',
    }, '测试-合同金额50万元，实际本期支付12,000元，应支付15000元')).toEqual({
      actualPaidAmount: '12000', payableAmount: '15000', contractAmount: '500000',
    });
    expect(payment?.extract({ actualPaidAmount: 12000, payableAmount: 12000, paymentRatio: '75' },
      '测试-实付一万二千元，支付比例为百分之七十五')).toEqual({ actualPaidAmount: '12000', paymentRatio: '75' });
    expect(payment?.extract({ actualPaidAmount: 2300, contractAmount: 30 },
      '测试-实付-2300元，合同金额30万元')).toEqual({});
  });

  it('进场时间不能充当退场时间，取样不能代表送检，未明确的审核意见和回复状态留空', () => {
    expect(voiceTemplate('acceptance', 'equipment_entry')?.extract({
      entryDate: '2026-12-01', acceptanceDate: '2026-12-01', exitDate: '2026-12-01', nextCheckDate: '2026-12-01',
      annualInspectionUntil: '2026-12-01', conclusion: 'approved', acceptor: '测试-负责人',
    }, '测试-今天进场两台切割机，暂不同意进场')).toEqual({ entryDate: '2026-12-01' });
    expect(voiceTemplate('sampling', 'witness')?.extract({
      sampledAt: '2026-12-01T09:00', sentAt: '2026-12-01T09:00', meetsDesign: false,
    }, '测试-上午九点在现场见证取样')).toEqual({ sampledAt: '2026-12-01T09:00' });
    expect(voiceTemplate('acceptance', 'hazard')?.extract({
      inspectionUnit: '测试-自动编造', acceptanceResult: 'pass', rectificationRequirements: '整改要求未明确提及',
    }, '测试-本次验收没有通过')).toEqual({});
    expect(voiceTemplate('document', 'contact_sheet')?.extract({
      issuer: '测试-自动编造', replyRequired: true, replied: false, replyStatus: '未回复',
    }, '测试-需要在明天之前回复')).toEqual({ replyRequired: true });
    expect(voiceTemplate('payment_claim', 'schedule_claim')?.extract({
      approvalDate: '2026-12-01', approvedDays: 0, claimDays: 5,
    }, '测试-今天提出工期索赔五天，业主还没审批')).toEqual({ claimDays: 5 });
  });

  it('口述否定时不能反填为肯定，尚待核实的布尔项不代选', () => {
    const safety = voiceTemplate('construction', 'safety');
    const source = '测试-安全员未到岗，特种作业人员持证上岗，尚未完成安全技术交底';
    expect(safety?.extract({ safetyManagerPresent: true, specialWorkerQualified: false, safetyBriefingDone: true }, source))
      .toEqual({});
    expect(safety?.extract({ safetyManagerPresent: false, specialWorkerQualified: true, safetyBriefingDone: false }, source))
      .toEqual({ safetyManagerPresent: false, specialWorkerQualified: true, safetyBriefingDone: false });
    expect(safety?.extract({ safetyManagerPresent: true, safetyBriefingDone: true }, '测试-安全员是否在岗待核实，需要进行安全交底'))
      .toEqual({});
    const entry = voiceTemplate('material_inspection', 'entry');
    expect(entry?.extract({ meetsDesign: true, entryApproved: true }, '测试-材料不符合设计要求，暂不同意进场')).toEqual({});
    expect(entry?.extract({ meetsDesign: false, entryApproved: false }, '测试-不满足设计，禁止进场'))
      .toEqual({ meetsDesign: false, entryApproved: false });
    expect(voiceTemplate('document', 'contact_sheet')?.extract({ replied: true, replyRequired: true },
      '测试-不需要回复，尚未收到回复')).toEqual({});
    expect(voiceTemplate('construction', 'environment')?.extract({ weatherOk: true }, '测试-今天在二层绑扎钢筋')).toEqual({});
  });

  it('只提到一项危大巡视检查时，其他选项不能由模型补齐，时间顺序颠倒不回填', () => {
    expect(voiceTemplate('inspection', 'hazard')?.extract({ inspectionItems: { 1: '具备', 3: '未在岗', 4: '已交底' } },
      '测试-检查时安全管理人员未在岗')).toEqual({ inspectionItems: [null, null, '未在岗', ...Array(13).fill(null)] });
    expect(voiceTemplate('side_station', 'quality')?.extract({
      startAt: '2026-12-01T10:00', endAt: '2026-12-01T08:00', sidePart: '测试-三层',
    }, '测试-三层上午八点至十点旁站')).toEqual({ sidePart: '测试-三层' });
  });

  it.each([
    [{ text: '' }, false], [{ text: '测'.repeat(4000) }, true], [{ text: '测'.repeat(4001) }, false],
    [{ audio, text }, false], [{}, false], [{ audio: '1'.repeat(2800000) }, false],
    [{ text, apiKey: 'fake' }, false], [{ text, recordDate: '2026-02-29' }, false],
  ] as const)('校验请求边界 %#', (data, expected) => {
    expect(recordVoiceRequest.safeParse({ ...form, ...data }).success).toBe(expected);
  });

  it('施工环境录音只展示已润色的说明，影响原因沿用同一份文字', async () => {
    const fetch = configure();
    const original = '因降雨原因导致施工暂停';
    const final = '受降雨影响，现场施工暂停。';
    fetch.mockResolvedValueOnce(Response.json({ text: original }))
      .mockResolvedValueOnce(completion({ polishedText: final }));
    const request = { ...form, groupCode: 'construction', subType: 'environment', audio };
    expect(await suggestRecord(request, new AbortController().signal)).toEqual({
      polishedText: final, content: { weatherOk: false, impactReason: final },
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    const messages = JSON.parse(String(fetch.mock.calls[1]![1]?.body)).messages;
    expect(messages[0].content).toContain('润色');
    expect(messages[1]).toEqual({ role: 'user', content: original });
  });

  it.each([
    ['今天，那个，下雨了，嗯，施工暂停了。', '今天，那个，下雨了，嗯，施工暂停了。'],
    ['因降雨导致现场施工暂停。', '受降雨影响，现场施工暂停两小时。'],
    ['测试-三号楼停工二十分钟。', '测试-3号楼停工30分钟。'],
    ['测试-三号楼墙面发现两处空鼓。', '测试-二号楼墙面发现两处空鼓。'],
    ['测试-三号楼墙面发现两处空鼓。', '测试-3号楼墙面发现3处空鼓。'],
  ])('录音润色仍夹杂口头语或改变具体读数时仅保留重试素材 %#', async (original, draft) => {
    const fetch = configure();
    fetch.mockResolvedValueOnce(Response.json({ text: original }))
      .mockResolvedValueOnce(completion({ polishedText: draft }));
    const request = { ...form, groupCode: 'construction', subType: 'environment', audio };
    expect(await suggestRecord(request, new AbortController().signal)).toEqual({ retryText: original, content: {} });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('楼号、处数和时长允许中文数字转换为阿拉伯数字', async () => {
    const fetch = configure();
    const original = '测试-三号楼发现两处空鼓，停工二十分钟。';
    const draft = '测试-3号楼发现2处空鼓，停工20分钟。';
    fetch.mockResolvedValueOnce(Response.json({ text: original }))
      .mockResolvedValueOnce(completion({ polishedText: draft }))
      .mockResolvedValueOnce(completion({ issues: '发现2处空鼓' }));
    expect(await suggest({ audio })).toEqual({ polishedText: draft, content: { issues: '发现2处空鼓' } });
  });

  it('人员资格表约束每行字段，润色与分栏都不能代签、补写审核结论', async () => {
    const fetch = configure();
    const original = '测试单位报审测试甲的安全员资格，证书有效期到2027年5月1日。';
    const draft = '测试单位报审测试甲的安全员资格，证书有效期至2027年5月1日。';
    const personnel = [{ name: '测试甲', post: '安全员', validUntil: '2027-05-01' }];
    fetch.mockResolvedValueOnce(completion({ polishedText: draft }))
      .mockResolvedValueOnce(completion({ unit: '测试单位', personnel, reviewer: '测试乙', approver: '测试丙', conclusion: '审核通过' }));
    const request = { ...form, groupCode: 'review', subType: 'personnel_qualification', text: original };
    expect(await suggestRecord(request, new AbortController().signal)).toEqual({
      polishedText: draft, content: { unit: '测试单位', personnel },
    });
    expect(JSON.parse(String(fetch.mock.calls[1]![1]?.body)).messages[0].content).toContain('人员表 personnel 每人一行');
  });

  it.each([
    ['测试-今天上午十点验收', '09:00', false],
    ['测试-今天上午十点验收', '10:00', true],
    ['测试-今天下午两点半验收', '14:30', true],
    ['测试-今天下午两点半验收', '02:30', false],
    ['测试-今天上午9:35验收', '09:30', false],
    ['测试-今天上午9:35验收', '09:35', true],
  ] as const)('口述时间 %s 和建议 %s 必须一致', (source, clock, valid) => {
    const candidate = { acceptanceTime: '2026-12-01T' + clock };
    expect(voiceTemplate('acceptance', 'hazard')?.extract(candidate, source)).toEqual(valid ? candidate : {});
  });

  it.each([
    ['测试-暂不同意进场', '测试-同意进场。'],
    ['测试-合同金额五万元', '测试-合同金额为5000元。'],
    ['测试-今日上午十点验收', '测试-今日上午九点验收。'],
    ['测试-安全员尚未到岗', '测试-安全员已到岗。'],
    ['测试-验收未通过', '测试-验收通过。'],
    ['测试-降雨未影响施工', '测试-受降雨影响，施工暂停。'],
    ['测试-要求整改', '测试-整改已完成。'],
    ['测试-要求返工', '测试-未按要求进行整改。'],
    ['测试-要求今天下班前返工，明天复查', '测试-要求返工，明日复查。'],
  ])('润色改变了原话中的事实，不能继续回填 %s', async (source, draft) => {
    const fetch = configure();
    fetch.mockResolvedValueOnce(completion({ polishedText: draft }));
    await expect(suggest({ text: source })).rejects.toMatchObject({ status: 422 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('录音中的抹灰术语由模型按语境校正，返工期限和复查安排必须传递到下一步', async () => {
    const fetch = configure();
    const original = '测试-抹灰有两处空谷，我让他们今天下班前返工，明天复查。';
    const draft = '测试-抹灰发现两处空鼓，要求今日下班前返工，明日复查。';
    const fields = { issues: '测试-抹灰发现两处空鼓', rectification: '今日下班前返工，明日复查' };
    fetch.mockResolvedValueOnce(Response.json({ text: original })).mockResolvedValueOnce(completion({ polishedText: draft }))
      .mockResolvedValueOnce(completion(fields));
    expect(await suggest({ audio })).toEqual({ polishedText: draft, content: fields });
    const polish = JSON.parse(String(fetch.mock.calls[1]![1]?.body)).messages[0].content;
    expect(polish).toContain('空鼓');
    expect(polish).toContain('今天下班前');
    const extract = JSON.parse(String(fetch.mock.calls[2]![1]?.body)).messages[1].content;
    expect(JSON.parse(extract).现场口述).toBe(draft);
  });

  it('纯语气词不生成现场记录，也不建议重复整理', async () => {
    const fetch = configure();
    fetch.mockResolvedValueOnce(Response.json({ text: '嗯，那个，呃。' }));
    await expect(suggest({ audio })).rejects.toMatchObject({ status: 422 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['受降雨影响，基坑开挖暂停。', false],
    ['虽然下雨，但没有停工，施工进度不受影响。', true],
    ['施工未受降雨影响。', true],
    ['今天天气良好，施工正常。', true],
    ['今天降雨。材料短缺导致暂停施工。', undefined],
    ['降雨是否影响施工，待确认。', undefined],
  ] as const)('施工环境只采用明确的天气影响判断 %s', async (source, weatherOk) => {
    const fetch = configure();
    fetch.mockResolvedValueOnce(completion({ polishedText: source }));
    const request = { ...form, groupCode: 'construction', subType: 'environment', text: source };
    const expected = weatherOk === undefined ? {} : weatherOk ? { weatherOk } : { weatherOk, impactReason: source };
    expect(await suggestRecord(request, new AbortController().signal)).toEqual({ polishedText: source, content: expected });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['webm', [0x1a, 0x45, 0xdf, 0xa3]], ['mp3', [0x49, 0x44, 0x33]], ['mp3', [0xff, 0xfb]],
    ['mp4', [0, 0, 0, 28, 102, 116, 121, 112]], ['ogg', [79, 103, 103, 83]],
  ] as const)('转写 %s 录音，先润色，按字段拆分时只发送模板、日期和润色稿', async (extension, header) => {
    const fetch = configure();
    const bytes = Buffer.from([...header, ...Array(24).fill(0)]);
    fetch.mockResolvedValueOnce(Response.json({ text })).mockResolvedValueOnce(completion({ polishedText }))
      .mockResolvedValueOnce(completion({ issues: '测试-钢筋间距偏大', approved: true, inspectionPart: '测试-三层' }));
    expect(await suggest({ audio: bytes.toString('base64') })).toEqual({
      polishedText, content: { issues: '测试-钢筋间距偏大', inspectionPart: '测试-三层' },
    });
    expect(fetch).toHaveBeenCalledTimes(3);
    const [asr, request] = fetch.mock.calls[0]!;
    const [chat, extraction] = fetch.mock.calls[2]!;
    expect(String(asr)).toBe('https://example.invalid/asr');
    const payload = request?.body as FormData;
    expect(payload.get('language')).toBe('zh');
    expect(payload.get('model')).toBe('test-fake-asr');
    const file = payload.get('file') as File;
    expect(file.name).toBe('record.' + extension);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes);
    expect(String(chat)).toBe('https://example.invalid/chat');
    expect(extraction?.redirect).toBe('error');
    expect(JSON.parse(String(extraction?.body)).messages).toEqual([
      { role: 'system', content: voiceTemplate('inspection', 'quality')?.prompt },
      { role: 'user', content: JSON.stringify({ 填写日期: '2026-12-01', 现场口述: polishedText }) },
    ]);
  });

  function officialServices() {
    const fetch = configure();
    vi.stubEnv('RECORD_VOICE_ASR_MODEL', 'qwen-audio-4-asr');
    vi.stubEnv('RECORD_VOICE_ASR_WORKSPACE_ID', 'ws-testfake');
    vi.stubEnv('RECORD_VOICE_ASR_REGION', 'cn-beijing');
    vi.stubEnv('RECORD_VOICE_ASR_KEY', 'fake-test-asr');
    vi.stubEnv('RECORD_VOICE_CHAT_MODEL', 'deepseek-flash');
    return fetch;
  }

  it.each([
    ['webm', 'audio/webm', [0x1a, 0x45, 0xdf, 0xa3]],
    ['mp3', 'audio/mpeg', [0xff, 0xfb]],
    ['mp4', 'audio/mp4', [0, 0, 0, 28, 102, 116, 121, 112]],
    ['ogg', 'audio/ogg', [79, 103, 103, 83]],
  ] as const)('将 %s 录音交给百炼，DeepSeek 凭独立密钥润色和填表', async (format, mime, header) => {
    const fetch = officialServices();
    const encoded = Buffer.from([...header, ...Array(24).fill(0)]).toString('base64');
    const issues = '测试-钢筋间距偏大';
    fetch.mockResolvedValueOnce(Response.json({ text, sentence: { text: '测试-末句' } }))
      .mockResolvedValueOnce(completion({ polishedText })).mockResolvedValueOnce(completion({ issues }));
    expect(await suggest({ audio: encoded })).toEqual({ polishedText, content: { issues } });
    expect(fetch).toHaveBeenCalledTimes(3);
    const [url, asr] = fetch.mock.calls[0]!;
    expect(String(url)).toBe('https://ws-testfake.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation');
    const headers = new Headers(asr?.headers);
    expect(headers.get('Authorization')).toBe('Bearer fake-test-asr');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get('X-DashScope-SSE')).toBe('disable');
    expect(JSON.parse(String(asr?.body))).toEqual({
      model: 'qwen-audio-4-asr',
      input: { messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: 'data:' + mime + ';base64,' + encoded } }] }] },
      parameters: { format, acoustic_scene: 'near_field', language_hints: ['zh'], vocabulary: { 箍筋: 3, 空鼓: 3, 旁站: 3, 浇筑: 3 } },
    });
    for (const [endpoint, req] of fetch.mock.calls.slice(1)) {
      expect(String(endpoint)).toBe('https://api.deepseek.com/chat/completions');
      expect(new Headers(req?.headers).get('Authorization')).toBe('Bearer fake-test-key');
      const body = JSON.parse(String(req?.body));
      expect(body.model).toBe('deepseek-flash');
      expect(body.thinking).toEqual({ type: 'disabled' });
      expect(body.response_format).toEqual({ type: 'json_object' });
      expect(body.messages[1].content).not.toContain(encoded);
    }
    expect(JSON.parse(String(fetch.mock.calls[1]![1]?.body)).messages[1].content).toBe(text);
    expect(JSON.parse(String(fetch.mock.calls[2]![1]?.body)).messages[1].content)
      .toBe(JSON.stringify({ 填写日期: form.recordDate, 现场口述: polishedText }));
  });

  it.each([
    ['ASR_WORKSPACE_ID', ''], ['ASR_WORKSPACE_ID', 'ws-test.invalid/other'],
    ['ASR_REGION', ''], ['ASR_REGION', 'cn-beijing.invalid'], ['ASR_KEY', ' '], ['CHAT_KEY', ''],
  ])('官方模型配置错误时先拦截，不上传录音 %s %#', async (key, value) => {
    const fetch = officialServices();
    vi.stubEnv('RECORD_VOICE_' + key, value);
    await expect(suggest({ audio })).rejects.toMatchObject({ status: 503 });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('百炼未给出完整转写时不拿末句填表', async () => {
    const fetch = officialServices();
    fetch.mockResolvedValueOnce(Response.json({ sentence: { text } }));
    await expect(suggest({ audio })).rejects.toMatchObject({ status: 422 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('无效录音、无声和配置缺失都不会调用整理接口', async () => {
    const fetch = configure();
    await expect(suggest({ audio: 'fake' })).rejects.toMatchObject({ status: 400 });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(Response.json({ text: ' ' }));
    await expect(suggest({ audio })).rejects.toMatchObject({ status: 422 });
    vi.stubEnv('RECORD_VOICE_CHAT_URL', 'http://example.invalid/test');
    await expect(suggest({ audio })).rejects.toMatchObject({ status: 503 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('转写已成功而润色失败时只返回重试素材，不返回错误详情或不完整的表单', async () => {
    const fetch = configure();
    fetch.mockResolvedValueOnce(Response.json({ text }))
      .mockResolvedValueOnce(new Response('fake-test-key', { status: 502 }));
    expect(await suggest({ audio })).toEqual({ retryText: text, content: {} });
  });

  it.each([{}, { polishedText: ' ' }, { polishedText: '测'.repeat(4001) }, { polishedText: ['测试'] },
    { polishedText: '好的，以下是润色后的内容：测试-已整改。' }, { polishedText: '测试-三层钢筋间距偏大，已完成整改。' },
  ])('未给出可用润色稿时不允许拆字段或拿转写替代成稿 %#', async result => {
    const fetch = configure();
    fetch.mockResolvedValueOnce(Response.json({ text })).mockResolvedValueOnce(completion(result));
    expect(await suggest({ audio })).toEqual({ retryText: text, content: {} });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('填表服务故障时不返回半成品，重试不需要再录音', async () => {
    const fetch = configure();
    fetch.mockResolvedValueOnce(Response.json({ text })).mockResolvedValueOnce(completion({ polishedText }))
      .mockResolvedValueOnce(new Response('测试-服务中断', { status: 503 }));
    expect(await suggest({ audio })).toEqual({ retryText: text, content: {} });
    fetch.mockResolvedValueOnce(completion({ polishedText })).mockResolvedValueOnce(completion({ issues: '测试-钢筋间距偏大' }));
    expect(await suggest({ text })).toEqual({ polishedText, content: { issues: '测试-钢筋间距偏大' } });
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it('服务异常、超长或损坏的模型响应不作为表单内容，也不回显上游错误', async () => {
    const fetch = configure();
    fetch.mockResolvedValueOnce(new Response('fake-test-key', { status: 502 }))
      .mockResolvedValueOnce(new Response('测'.repeat(45000)))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'fake-test-key' } }] }));
    await expect(suggest({ text })).rejects.toMatchObject({ status: 502, message: '智能填表服务暂时不可用，请稍后重试' });
    await expect(suggest({ text })).rejects.toMatchObject({ status: 502, message: '识别结果过长，请分段描述' });
    await expect(suggest({ text })).rejects.toMatchObject({ status: 502, message: '智能填表未完成，请稍后重试' });
  });
});

describe('项目语音上下文', () => {
  const meeting = { ...form, groupCode: 'meeting', subType: 'regular', audio };
  const chief = { name: '测试甲', position: 'chief_supervisor' };
  const recorder = { name: '测试乙', position: 'inspector' };
  const other = { name: '测试丙', position: 'prof_supervisor' };
  const context = { company: '测试公司', project: '测试工程', status: 'in_progress',
    knowledge: ['测试模板支撑应稳固'], members: [chief, recorder, other] };
  const run = (members = context.members) => suggestRecord(meeting, new AbortController().signal,
    async () => ({ ...context, members }));
  const source = '主持人总监测诗甲，记录人测诗乙，讨论模板支撑';
  const polished = '主持人总监测试甲，记录人测试乙，讨论模板支撑。';

  it('按岗位和全名核对同音，润色和拆字段使用同一份授权背景，不发送其他人名', async () => {
    const fetch = configure().mockResolvedValueOnce(Response.json({ text: source }))
      .mockResolvedValueOnce(completion({ polishedText: polished }))
      .mockResolvedValueOnce(completion({ host: chief.name, recorder: recorder.name }));
    expect(await run([...context.members, { ...other, name: '测事甲' }])).toEqual({
      polishedText: polished, content: { host: chief.name, recorder: recorder.name },
    });
    for (const i of [1, 2]) {
      const messages = JSON.parse(String(fetch.mock.calls[i]![1]?.body)).messages;
      expect(messages[0].content).toContain('CSPMS');
      expect(messages[0].content).toContain('host：会议主持人');
      expect(messages[0].content).toContain('recorder：');
      expect(JSON.parse(messages[1].content).参考资料).toEqual({
        监理公司: context.company, 项目: context.project, 项目状态: 'in_progress', 知识片段: context.knowledge,
      });
      expect(JSON.parse(messages[1].content).现场口述).toBe(i === 1 ? polished.slice(0, -1) : polished);
      expect(JSON.stringify(messages)).not.toMatch(/测试丙|测事甲/u);
    }
  });

  it.each(['测试甲', '测事甲'])('同岗位存在重名或同音 %s 时停止，不交给模型猜测', async name => {
    const fetch = configure().mockResolvedValueOnce(Response.json({ text: source }));
    await expect(run([...context.members, { ...chief, name }])).rejects.toMatchObject({ status: 422 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('拦截模型互换主持和记录职责', async () => {
    configure().mockResolvedValueOnce(Response.json({ text: source }))
      .mockResolvedValueOnce(completion({ polishedText: polished }))
      .mockResolvedValueOnce(completion({ host: recorder.name, recorder: chief.name }));
    await expect(run()).rejects.toMatchObject({ status: 422 });
  });

  it('只有简称时不能擅自补齐，正文也不能加入未提及的项目人员', async () => {
    configure().mockResolvedValueOnce(Response.json({ text: '测工主持例会' }))
      .mockResolvedValueOnce(completion({ polishedText: '测试丙主持例会。' }));
    await expect(run()).rejects.toMatchObject({ status: 422 });
  });

  it('不能把简称当作全名，不影响其他可靠字段', async () => {
    configure().mockResolvedValueOnce(Response.json({ text: '测工主持测试例会' }))
      .mockResolvedValueOnce(completion({ polishedText: '测工主持测试例会。' }))
      .mockResolvedValueOnce(completion({ host: '测工', meetingName: '测试例会' }));
    expect(await run([{ name: '测功', position: 'inspector' }])).toEqual({ polishedText: '测工主持测试例会。', content: { meetingName: '测试例会' } });
  });

  it('不能把知识片段写成现场事实', async () => {
    configure().mockResolvedValueOnce(Response.json({ text: '讨论模板支撑' }))
      .mockResolvedValueOnce(completion({ polishedText: '讨论模板支撑。' }))
      .mockResolvedValueOnce(completion({ content: '测试模板支撑应稳固。' }));
    await expect(run()).rejects.toMatchObject({ status: 422 });
  });

  it('人名在动词前也要按职责核对，防止互换', async () => {
    const description = '测试甲主持，测试乙记录';
    configure().mockResolvedValueOnce(Response.json({ text: description }))
      .mockResolvedValueOnce(completion({ polishedText: description + '。' }))
      .mockResolvedValueOnce(completion({ host: '测试乙', recorder: '测试甲' }));
    await expect(run()).rejects.toMatchObject({ status: 422 });
  });

  it('外来人员的姓名也不能让模型凭空补全', async () => {
    configure().mockResolvedValueOnce(Response.json({ text: '今天讨论模板支撑' }))
      .mockResolvedValueOnce(completion({ polishedText: '今天由测试丁主持讨论模板支撑。' }));
    await expect(run()).rejects.toMatchObject({ status: 422 });
  });

  it('审查人和审核人不能互换，不能把在场人员自动当成签字人', async () => {
    const description = '测试乙审查，测试甲审核';
    configure().mockResolvedValueOnce(Response.json({ text: description }))
      .mockResolvedValueOnce(completion({ polishedText: description + '。' }))
      .mockResolvedValueOnce(completion({ reviewer: '测试甲', approver: '测试乙' }));
    await expect(suggestRecord({ ...meeting, groupCode: 'review', subType: 'personnel_qualification' },
      new AbortController().signal, async () => context)).rejects.toMatchObject({ status: 422 });
  });

  it('润色保留岗位，姓名栏只写核实过的全名', async () => {
    configure().mockResolvedValueOnce(Response.json({ text: '主持人是总监测试甲，记录人是测试乙' }))
      .mockResolvedValueOnce(completion({ polishedText: '主持人为总监测事甲，记录人为测事乙。' }))
      .mockResolvedValueOnce(completion({ host: '总监测事甲', recorder: '测事乙' }));
    expect(await run([{ ...chief, name: '测事甲' }, { ...recorder, name: '测事乙' }])).toEqual({
      polishedText: '主持人为总监测事甲，记录人为测事乙。', content: { host: '测事甲', recorder: '测事乙' },
    });
  });
});

describe('每日记录语音选择', () => {
  function choose(groupCode: string, subType: string, text: string) {
    return suggestRecord({ ...form, groupCode, subType, text }, new AbortController().signal);
  }

  it('只说选项时按表单直接选择，混合中文和数字题号，不能要求模型补全其他题', async () => {
    const fetch = configure();
    const result = await choose('inspection', 'hazard', '第一项不具备，第三项选第二个，第4项选已交底，第十六项正在整改');
    expect(result.content).toEqual({ inspectionItems: [
      '不具备', null, '履职较差', '已交底', ...Array(11).fill(null), '正在整改',
    ] });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('遍历所有每日记录，逐个验证开关的两个方向和每个单选值', () => {
    let count = 0;
    for (const group of DAILY_RECORD_GROUP_MODULES) {
      for (const type of group.subTypes) {
        const template = voiceTemplate(group.code, type.code)!;
        for (const line of template.structure.split('\n')) {
          const match = /^(\w+)：(.+?)，(true 或 false|选 .+)$/u.exec(line);
          if (!match) continue;
          const [, key, label, options] = match;
          const choices: [string | boolean, string][] = options === 'true 或 false'
            ? [[true, '是'], [false, '否']]
            : options!.slice(2).split('/').map(pair => pair.split('=') as [string, string]);
          for (const [value, name] of choices) {
            const row = type.code === 'company_qualification';
            const text = (row ? '第一行' : '') + label + '选' + name;
            const selected = template.selections(text);
            expect(selected.commandsOnly, text).toBe(true);
            if (row) expect(selected.extra).toEqual({ rowChoices: { 1: value } });
            else expect(selected.content, text).toEqual({ [key!]: value });
          }
          count++;
        }
      }
    }
    expect(count).toBe(28);
  });

  it.each([
    ['acceptance', 'unit', '验收结果选不通过，验收结果选通过', { result: 'fail' }],
    ['construction', 'safety', '安全员可能在岗', { safetyManagerPresent: true }],
    ['acceptance', 'unit', '验收结果是否通过', { result: 'pass' }],
  ] as const)('不采纳有歧义的模型判断 %s.%s %s', (group, code, text, output) => {
    expect(voiceTemplate(group, code)!.extract(output, text)).toEqual({});
  });

  it('16题每个选项均可按题号选择，包含带逗号的选项', async () => {
    configure();
    for (const [i, item] of HAZARD_INSPECTION_ITEMS.entries()) {
      for (const option of item.options) {
        const result = await choose('inspection', 'hazard', '第' + (i + 1) + '项，选择' + option);
        expect(result.content).toEqual({ inspectionItems: HAZARD_INSPECTION_ITEMS.map((_, j) => j === i ? option : null) });
      }
    }
  });

  it.each([
    ['inspection', 'hazard', '第一项未具备，第三项不在岗履职', {
      inspectionItems: ['不具备', null, '未在岗', ...Array(13).fill(null)],
    }],
    ['construction', 'safety', '特种作业人员没有持证上岗', { specialWorkerQualified: false }],
    ['construction', 'safety', '安全员还需要到岗', {}],
    ['material_inspection', 'entry', '没有同意进场，材料没有满足设计要求', { entryApproved: false, meetsDesign: false }],
    ['check', 'special', '本次检查属于安全类', { category: 'safety' }],
    ['acceptance', 'unit', '验收结果选第二个', { result: 'fail' }],
    ['acceptance', 'unit', '验收结果选不通过，验收已通过', {}],
    ['acceptance', 'unit', '验收结果选第三个', {}],
  ] as const)('按原话处理口语否定、类别及单选序号 %s.%s %s', (group, code, source, expected) => {
    expect(voiceTemplate(group, code)!.selections(source).content).toEqual(expected);
  });

  it('常用口语和选项序号可混用', () => {
    const selected = voiceTemplate('inspection', 'hazard')!.selections(
      '第二项选择第一项，安全员没有到岗，特种作业人员都持证上岗，材料已经验收，整改还在进行中');
    expect(selected.content.inspectionItems).toEqual([
      null, '已完善', '未在岗', null, '未发现违规', null, null, null, null, '已检查验收',
      null, null, null, null, null, '正在整改',
    ]);
  });

  it('按自然描述匹配题目并保留否定含义，不受模型错误答案影响', async () => {
    const text = '安全员没到岗，班前安全交底已完成，材料还没验收，正在整改';
    configure().mockResolvedValueOnce(completion({ polishedText: text + '。' }))
      .mockResolvedValueOnce(completion({ inspectionItems: { 3: '在岗履职', 8: '影响较大' } }));
    expect((await choose('inspection', 'hazard', text)).content).toEqual({ inspectionItems: [
      null, null, '未在岗', '已交底', ...Array(5).fill(null), '未检查验收', ...Array(5).fill(null), '正在整改',
    ] });
  });

  it.each([
    ['construction', 'safety', '安全管理人员到岗选否，安全技术交底已做选是', { safetyManagerPresent: false, safetyBriefingDone: true }],
    ['material_inspection', 'entry', '类型选择构配件，是否同意进场选否', { category: 'component', entryApproved: false }],
    ['payment_claim', 'other_payment', '款项类型选监测单位', { paymentType: 'monitoring' }],
    ['meeting', 'topic', '类别选安全类', { category: 'safety' }],
    ['acceptance', 'hazard', '验收结果选验收不通过', { acceptanceResult: 'fail' }],
    ['sampling', 'parallel', '检验结果选不合格', { result: 'fail' }],
    ['document', 'contact_sheet', '是否需要回复选否', { replyRequired: false }],
  ] as const)('按各表单字段控制单选和开关 %s.%s', async (group, code, source, expected) => {
    configure();
    expect((await choose(group, code, source)).content).toEqual(expected);
  });

  it('天气开关和影响原因可在一段话内描述，不把开关标签当作现场情况', async () => {
    const polishedText = '受降雨影响，现场暂停施工。';
    configure().mockResolvedValueOnce(completion({ polishedText }));
    const result = await choose('construction', 'environment', '天气状况良好，不影响施工选否，因降雨暂停施工');
    expect(result.content).toEqual({ weatherOk: false, impactReason: polishedText });
  });

  it('只调整已指定的审查行，不凭空增加审查项', async () => {
    configure();
    expect(await choose('review', 'company_qualification', '第二行结果选不符合')).toMatchObject({
      content: {}, rowChoices: { 2: 'nonconform' },
    });
  });

  it.each(['第三项是否在岗待确认', '第十七项选未在岗', '第三项不要选未在岗', '第三项未在岗，第三项在岗履职',
    '第三项选第四个', '第三项在岗履职还是未在岗', '第4项选未在岗', '全部正常'])('不根据模糊或矛盾指令代填 %s', async source => {
    configure().mockResolvedValueOnce(completion({ polishedText: source + '。' }))
      .mockResolvedValueOnce(completion({ inspectionItems: { 3: '未在岗' } }));
    expect((await choose('inspection', 'hazard', source)).content).toEqual({});
  });
});

describe('按表单管理时间', () => {
  function fill(groupCode: string, subType: string, source: string) {
    return suggestRecord({ groupCode, subType, recordDate: '2026-12-31', text: source }, new AbortController().signal);
  }

  it('全部 39 种表单均可明确改填写日期，日期不混入业务内容', async () => {
    const fetch = configure();
    for (const group of DAILY_RECORD_GROUP_MODULES) for (const item of group.subTypes) {
      expect(await fill(group.code, item.code, '请把填写日期改为明天。')).toEqual({
        polishedText: '填写日期：2027-01-01。', content: {}, timeEdits: { recordDate: '2027-01-01' },
      });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['记录日期设为二零二八年二月二十九日', '2028-02-29'],
    ['填报日期：2027-01-02', '2027-01-02'],
    ['填写日期，昨天', '2026-12-30'],
    ['把这条记录的日期改到下周一', '2027-01-04'],
    ['填写日期改成12月1号', '2026-12-01'],
  ])('识别明确的记录日期 %s', async (source, expected) => {
    configure();
    expect(await fill('construction', 'environment', source)).toHaveProperty('timeEdits', { recordDate: expected });
  });

  it('转写不带停顿时也分清填写日期和连续旁站时段', async () => {
    configure();
    expect(await fill('side_station', 'quality', '把填写日期改为昨天下午2点到4点半旁站。')).toEqual({
      polishedText: '填写日期：2026-12-30；旁站开始时间：2026-12-30 14:00；旁站结束时间：2026-12-30 16:30。',
      content: { startAt: '2026-12-30T14:00', endAt: '2026-12-30T16:30' },
      timeEdits: { recordDate: '2026-12-30' },
    });
  });

  it('新填写日期用于同句中的时刻，独立指定的提醒日期仍按原基准计算', async () => {
    configure();
    expect(await fill('acceptance', 'safety', '填写日期改为昨天，下午三点验收，明早九点提醒')).toMatchObject({
      content: { acceptedAt: '2026-12-30T15:00', reminderTime: '2027-01-01T09:00' },
      timeEdits: { recordDate: '2026-12-30' },
    });
  });

  it('填写日期和单选可同时修改，无须让模型判断日期', async () => {
    const fetch = configure();
    expect(await fill('acceptance', 'unit', '填写日期改为昨天，验收结果选通过')).toMatchObject({
      content: { result: 'pass' }, timeEdits: { recordDate: '2026-12-30' },
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('施工环境的影响原因不包含改日期的指令', async () => {
    const polishedText = '受降雨影响，现场暂停施工。';
    configure().mockResolvedValueOnce(completion({ polishedText }));
    expect(await fill('construction', 'environment', '因降雨暂停施工，填写日期改成昨天')).toEqual({
      polishedText, content: { weatherOk: false, impactReason: polishedText }, timeEdits: { recordDate: '2026-12-30' },
    });
  });

  it('口述填写日期和现场事实时分开处理，模型不能更改日期', async () => {
    const source = '测试-检查模板松动';
    const fetch = configure().mockResolvedValueOnce(completion({ polishedText: source + '。' }))
      .mockResolvedValueOnce(completion({ issues: source, recordDate: '2027-01-01' }));
    expect(await fill('inspection', 'quality', '记录日期改为昨天，' + source)).toEqual({
      polishedText: source + '。', content: { issues: source }, timeEdits: { recordDate: '2026-12-30' },
    });
    expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body)).messages[1].content).toBe(source);
  });

  it.each(['明天三点开会', '昨天检查现场', '填写日期改为2026年2月29日', '不要把填写日期改成昨天',
    '填写日期昨天还是今天', '填写日期改成昨天，记录日期改为明天', '清空填写日期', '填写日期改成明天？',
    '填写日期改为昨天或者明天', '填写日期改为下个月3号'])('不推断或清空主日期 %s', source => {
    expect(voiceTemplate('meeting', 'regular')!.schedule(source, '2026-12-31').extra)
      .not.toHaveProperty('timeEdits.recordDate');
  });

  it('逐一核对每张表的日期和时间控件', () => {
    let count = 0;
    for (const group of DAILY_RECORD_GROUP_MODULES) for (const form of group.subTypes) {
      const template = voiceTemplate(group.code, form.code)!;
      for (const [, key, label, format] of template.structure.matchAll(/^(\w+)：(.+?)，(YYYY-MM-DD(?:THH:mm)?)/gmu)) {
        const clock = format!.endsWith('mm');
        const command = (key === 'validUntil' ? '第一行' : '') + label + '设置为2027年1月2日' + (clock ? '下午三点半' : '');
        const result = template.schedule(command, '2026-12-31');
        expect(result.commandsOnly, command).toBe(true);
        if (key === 'validUntil') expect(result.extra).toEqual({ timeEdits: { personnelDates: { 1: '2027-01-02' } } });
        else expect(result.content, command).toEqual({ [key!]: clock ? '2027-01-02T15:30' : '2027-01-02' });
        count++;
      }
    }
    expect(count).toBe(43);
  });

  it('证书只按对应人员的原话取日期，不采纳模型虚构或错配的有效期', () => {
    const template = voiceTemplate('review', 'personnel_qualification')!;
    const source = '测试甲证书有效期到2027年1月2日。测试乙证书有效期待定。';
    const personnel = ['测试甲', '测试乙'].map(name => ({ name, post: '测试岗位', validUntil: '2027-06-03' }));
    expect(template.extract({ personnel }, source, undefined, template.schedule(source, '2026-12-31')))
      .toEqual({ personnel: [{ name: '测试甲', post: '测试岗位', validUntil: '2027-01-02' }, { name: '测试乙', post: '测试岗位' }] });
  });

  it.each([
    ['meeting', 'regular', '周五上午八点开会，提前半小时提醒我', { meetingAt: '2027-01-01T08:00', reminderTime: '2027-01-01T07:30' }],
    ['side_station', 'quality', '明天上午八点开始旁站，十点半结束', { startAt: '2027-01-01T08:00', endAt: '2027-01-01T10:30' }],
    ['side_station', 'quality', '旁站开始时间下午两点，旁站结束时间五点', { startAt: '2026-12-31T14:00', endAt: '2026-12-31T17:00' }],
    ['acceptance', 'unit', '明年1月2日下午3点验收', { acceptedAt: '2027-01-02T15:00' }],
    ['inspection', 'quality', '明早九点提醒我', { reminderTime: '2027-01-01T09:00' }],
    ['meeting', 'regular', '后天下午三点开会，明晚八点一刻提醒', { meetingAt: '2027-01-02T15:00', reminderTime: '2027-01-01T20:15' }],
    ['side_station', 'quality', '上午八点到十点半旁站', { startAt: '2026-12-31T08:00', endAt: '2026-12-31T10:30' }],
    ['side_station', 'safety', '旁站时间明天下午两点到四点三刻', { startAt: '2027-01-01T14:00', endAt: '2027-01-01T16:45' }],
    ['side_station', 'hazard', '今晚十点到明天凌晨一点', { startTime: '2026-12-31T22:00', endTime: '2027-01-01T01:00' }],
    ['sampling', 'witness', '今天上午九点取样，下午三点二十分送检，报告日期为2027年1月7日',
      { sampledAt: '2026-12-31T09:00', sentAt: '2026-12-31T15:20', reportDueDate: '2027-01-07' }],
    ['acceptance', 'equipment_entry', '进场日期昨天，验收日期今天，退场日期2027-01-18',
      { entryDate: '2026-12-30', acceptanceDate: '2026-12-31', exitDate: '2027-01-18' }],
    ['acceptance', 'hazard', '验收时间改为下午3:05', { acceptanceTime: '2026-12-31T15:05' }],
    ['check', 'special', '检查日期十二月三十日，回复日期明天', { checkDate: '2026-12-30', replyDate: '2027-01-01' }],
    ['payment_claim', 'cost_claim', '索赔时间今天，审批日期下周一', { claimDate: '2026-12-31', approvalDate: '2027-01-04' }],
    ['material_inspection', 'entry', '今天下午三点', { acceptedAt: '2026-12-31T15:00' }],
  ] as const)('按明确的口述选择时间 %s.%s %s', async (group, code, source, expected) => {
    const fetch = configure();
    expect((await fill(group, code, source)).content).toEqual(expected);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('提醒我开会只设置提醒，不擅自推断会议时间', async () => {
    const source = '明天上午九点提醒我开会';
    configure().mockResolvedValueOnce(completion({ polishedText: source + '。' }))
      .mockResolvedValueOnce(completion({ meetingAt: '2027-01-01T09:00' }));
    expect((await fill('meeting', 'regular', source)).content).toEqual({ reminderTime: '2027-01-01T09:00' });
  });

  it('只清空指定的提醒时间，按行设置证书到期日', async () => {
    configure();
    expect(await fill('inspection', 'safety', '清空提醒时间')).toMatchObject({ content: {}, timeEdits: { clear: ['reminderTime'] } });
    expect(await fill('review', 'personnel_qualification', '第二行证书有效期至二零二八年二月二十九日'))
      .toMatchObject({ content: {}, timeEdits: { personnelDates: { 2: '2028-02-29' } } });
  });

  it.each(['验收时间明天下午', '验收时间二月三十号下午三点', '验收时间25:30', '验收时间九点或十点',
    '明天下午三点是否验收', '验收时间上午八点，验收时间九点', '验收时间明天下午三点七十分', '今天下午三点要求整改'])(
    '不让模型补齐无依据的时间 %s', async source => {
      configure().mockResolvedValueOnce(completion({ polishedText: source + '。' }))
        .mockResolvedValueOnce(completion({ acceptedAt: '2026-12-31T15:00', reminderTime: '2026-12-31T15:00' }));
      expect((await fill('acceptance', 'safety', source)).content).toEqual({});
    });
  it('混合描述保留润色正文，根据原话核对日期和时刻，不采纳模型调换的字段', async () => {
    const source = '今天下午三点验收，明天上午九点提醒，测试-模板松动';
    configure().mockResolvedValueOnce(completion({ polishedText: source + '。' }))
      .mockResolvedValueOnce(completion({ acceptedAt: '2027-01-01T09:00', reminderTime: '2026-12-31T15:00', issues: '测试-模板松动' }));
    expect((await fill('acceptance', 'safety', source)).content).toEqual({
      acceptedAt: '2026-12-31T15:00', reminderTime: '2027-01-01T09:00', issues: '测试-模板松动',
    });
  });
});
