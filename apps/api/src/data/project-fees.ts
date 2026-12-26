import type { TenantScope } from '../permissions/scope.ts';
import { audit, lockPlatformWriter, type PlatformWriteScope } from './platform-system.ts';
import type { Db } from './db.ts';
import type { PlatformAdminScope } from './platform-scope.ts';
import type { ProjectStatus } from './types.ts';
import { type ProjectStatusActorScope, ProjectStatusError, PROJECT_STATUS_ERROR_CODES } from './project-status.ts';
import { PROJECT_COST_MAX_CENTS, projectCostCentsToNumeric, projectCostNumericToCents } from './projects.ts';

// 停用只限制客户访问。平台仍需结算存量项目，终止后仅可查阅。
export const CAN_SETTLE = `t.service_ended_at IS NULL AND p.status IN ('in_progress','closing','closed')`;

type FeeScope = PlatformAdminScope | TenantScope;

interface FeeTerm {
  dueDate: string;
  amount: string;
}

interface FeeRecord {
  operation: 'receipt' | 'refund' | 'adjustment' | 'rate' | 'schedule' | null;
  delta: string | null;
  occurredOn: string | null;
  schedule: FeeTerm[] | null;
  refundOf: string | null;
  id: string;
  kind: 'company_offer' | 'platform_offer' | 'approved' | 'billing';
  amount: string | null;
  previousAmount: string | null;
  feePerDay: string | null;
  note: string | null;
  actorName: string;
  at: Date;
}

export async function listFeeRecords(db: Db, scope: FeeScope, projectId: string) {
  const tenantId = scope.kind === 'tenant' ? scope.tenantId : null;
  const rows = await db.query<FeeRecord>(
    `SELECT f.id, f.kind, f.operation, f.delta::text, f.occurred_on AS "occurredOn",
            f.schedule, f.refund_of AS "refundOf", f.amount::text, f.previous_amount::text AS "previousAmount",
            f.fee_per_day::text AS "feePerDay", CASE WHEN $2::uuid IS NOT NULL AND f.kind = 'approved' THEN NULL ELSE f.note END AS note, u.display_name AS "actorName", f.created_at AS at
     FROM project_fee_records f JOIN users u ON u.id = f.actor_user_id
     WHERE f.project_id = $1 AND ($2::uuid IS NULL OR (f.tenant_id = $2 AND f.kind <> 'billing'))
     ORDER BY f.created_at DESC, f.id DESC`,
    [projectId, tenantId],
  );
  return rows.rows;
}

export async function companyProjectPrices(db: Db, scope: TenantScope, projectId: string) {
  const result = await db.query<{
    reviewVersion: string; applyCost: string | null; approvedCost: string | null;
    cost: string | null; priceReviewRequired: boolean;
    status: ProjectStatus;
  }>(
    `SELECT review_version AS "reviewVersion", COALESCE(apply_cost, cost)::text AS "applyCost",
            cost::text, (approved_cost IS NULL OR price_review_required) AS "priceReviewRequired",
            approved_cost::text AS "approvedCost", status
     FROM projects WHERE tenant_id = $1 AND id = $2`,
    [scope.tenantId, projectId],
  );
  const project = result.rows[0];
  if (!project) return null;
  return {
    ...project,
    fees: await listFeeRecords(db, scope, projectId),
    events: await projectReviewEvents(db, scope.tenantId, projectId),
  };
}

type Billing = { note: string; reviewVersion: string } & (
  | {
      kind: 'billing';
      approvedCost?: number;
      amount?: number | null;
      feePerDay?: number | null;
      terms?: { dueDate: string; amount: number }[];
    }
  | {
      kind: 'contact'; revision: string | null; asOf: string; reviewOn?: string;
      promise?: { on: string; amount: number }; withdrawPromise?: true;
    }
  | { kind: 'receipt'; amount: number; occurredOn: string }
  | { kind: 'refund'; amount: number; occurredOn: string; refundOf: string | null }
);

async function currentTerms(db: Db, tenantId: string, projectId: string) {
  const result = await db.query<FeeTerm & { remaining: string; overdue: boolean }>(
    `SELECT due_date AS "dueDate", amount::text, remaining::text, (past_due AND remaining>0) AS overdue
     FROM project_fee_settlements WHERE tenant_id=$1 AND project_id=$2 ORDER BY due_date`,
    [tenantId, projectId],
  );
  return result.rows;
}

interface FeeProject {
  id: string;
  tenant_id: string;
  collected_fee: string | null;
}

async function refundSources(db: Db, project: FeeProject) {
  const balance = projectCostNumericToCents(project.collected_fee) ?? 0;
  if (balance <= 0) return [];
  const receipts = await db.query<{ id: string; occurredOn: string; amount: string; available: string; note: string }>(
    `SELECT r.id,r.occurred_on AS "occurredOn",r.delta::text AS amount,r.note,
            (r.delta + coalesce(sum(f.delta),0))::text AS available
     FROM project_fee_records r
     LEFT JOIN project_fee_records f ON f.tenant_id=r.tenant_id AND f.project_id=r.project_id AND f.refund_of=r.id
     WHERE r.tenant_id=$1 AND r.project_id=$2 AND r.operation='receipt'
     GROUP BY r.id HAVING r.delta + coalesce(sum(f.delta),0)>0
     ORDER BY r.occurred_on DESC,r.created_at DESC,r.id DESC`,
    [project.tenant_id, project.id],
  );
  // 一期实收及后续调增余额只能退回可用差额，不把旧累计值冒充逐笔收款。
  const sources: {
    id: string | null; occurredOn: string | null; amount: string | null; available: string; note: string | null;
  }[] = [];
  let unassigned = balance;
  for (const receipt of receipts.rows) {
    const available = projectCostNumericToCents(receipt.available) ?? 0;
    unassigned -= available;
    sources.push({ ...receipt, available: projectCostCentsToNumeric(Math.min(balance, available)) });
  }
  if (unassigned > 0) {
    sources.push({ id: null, occurredOn: null, amount: null, available: projectCostCentsToNumeric(unassigned), note: null });
  }
  return sources;
}

export async function projectFeeAccount(db: Db, _scope: PlatformAdminScope, project: FeeProject) {
  const position = await db.query(
    `SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date AS today,
            a.remaining, a.overdue, a.checked, a.settled, a.follow_on AS "reviewOn",
            a.promise_on AS "promiseOn",a.promise_amount AS "promiseAmount",
            a.promise_left AS "promiseLeft",a.promise_state AS "promiseState",
            a.next_due_date AS "nextDueDate", a.next_amount AS "nextAmount"
     FROM (SELECT 1) d LEFT JOIN platform_fee_collection a ON a.tenant_id=$1 AND a.project_id=$2`,
    [project.tenant_id, project.id],
  );
  const contacts = await db.query(
    `SELECT c.id, c.created_at AS at, u.display_name AS actor, c.note, c.approved, c.collected,
            c.remaining,c.overdue,c.due_date AS "dueDate",c.review_on AS "reviewOn",
            c.promise_on AS "promiseOn", c.promise_amount AS "promiseAmount", c.withdraw_promise AS "withdrawPromise",
            b.state AS "promiseState", b.paid AS "promisePaid"
     FROM project_fee_contacts c JOIN users u ON u.id=c.actor_user_id
     LEFT JOIN platform_fee_promises b ON b.id=c.id
     WHERE c.tenant_id=$1 AND c.project_id=$2 ORDER BY c.created_at DESC,c.id DESC`,
    [project.tenant_id, project.id],
  );
  return {
    ...position.rows[0],
    contacts: contacts.rows,
    terms: await currentTerms(db, project.tenant_id, project.id),
    refundSources: await refundSources(db, project),
  };
}

function conflict(message: string): never {
  throw new ProjectStatusError(PROJECT_STATUS_ERROR_CODES.staleStatus, message);
}

// 核价与收款可分别办理，也可一起保存。仅对实际变更的项目写历史。
export async function recordProjectFee(
  db: Db,
  scope: PlatformWriteScope,
  projectId: string,
  input: Billing,
): Promise<void> {
  await db.transaction(async (tx) => {
    if (!await lockPlatformWriter(tx, scope, 'billing')) {
      throw new ProjectStatusError(PROJECT_STATUS_ERROR_CODES.permissionDenied, '需要平台管理员权限');
    }
    const result = await tx.query<{
      id: string; tenant_id: string; target: string; can_settle: boolean; ended: boolean; review_version: string; today: string;
      approved_cost: string | null; price_review_required: boolean;
      collected_fee: string | null; fee_per_day: string | null; is_active: boolean;
    }>(
      `SELECT p.id, (now() AT TIME ZONE 'Asia/Shanghai')::date AS today, p.tenant_id, p.review_version, t.is_active,
              t.name || ' · ' || p.name AS target, (${CAN_SETTLE}) AS can_settle,
              t.service_ended_at IS NOT NULL AS ended, p.approved_cost::text,
              p.price_review_required, p.collected_fee::text, p.fee_per_day::text
       FROM projects p JOIN tenants t ON t.id=p.tenant_id
       WHERE p.id=$1 FOR UPDATE OF p FOR SHARE OF t`,
      [projectId],
    );
    const row = result.rows[0];
    if (!row) throw new ProjectStatusError(PROJECT_STATUS_ERROR_CODES.projectNotFound, '项目不存在');
    if (row.ended) conflict('公司已终止合作，收费记录仅供查阅');
    if (row.review_version !== input.reviewVersion) conflict('项目或费用已变更，请重新打开后确认');
    if (!row.can_settle) conflict('当前项目不可登记收费');

    const target = { targetId: projectId, target: row.target };
    if (input.kind === 'contact') {
      // 跟进和对账与收款共用项目锁，另外核对上一条记录，避免两名经办人同时覆盖跟进约定。
      if (row.approved_cost === null) conflict('请先核准项目收费');
      if (row.today !== input.asOf) conflict('业务日期已变化，请重新打开后确认');
      const state = await tx.query(
        `SELECT a.*, (SELECT id FROM project_fee_contacts c WHERE c.tenant_id=a.tenant_id
             AND c.project_id=a.project_id ORDER BY c.created_at DESC,c.id DESC LIMIT 1) AS revision
         FROM platform_fee_collection a WHERE a.tenant_id=$1 AND a.project_id=$2`,
        [row.tenant_id, projectId],
      );
      const position = state.rows[0];
      if (!position || input.revision !== position.revision) conflict('跟进记录已变化，请重新打开后确认');
      const promise = input.promise;
      if (promise && input.withdrawPromise) conflict('请重新选择跟进结果');
      if (input.withdrawPromise && !position.promise_on) conflict('当前没有可撤销的承诺');
      if (promise || input.withdrawPromise) {
        if (!input.reviewOn) conflict('请填写下次跟进日期');
      }
      if (promise) {
        if (row.price_review_required) conflict('请先复核项目价格');
        if (promise.on < row.today) conflict('承诺回款日不能早于今天');
        if (position.remaining === null) conflict('请先核实累计实收或安排账期');
        if (promise.amount > (projectCostNumericToCents(position.remaining) ?? 0)) conflict('承诺金额不能超过项目未收金额');
      }
      if (input.reviewOn) {
        if (input.reviewOn <= row.today) conflict('下次跟进日期须晚于今天');
        if ((projectCostNumericToCents(position.target) ?? 0) <= (projectCostNumericToCents(row.collected_fee) ?? 0)) conflict('当前没有待收款项');
      } else {
        if (row.price_review_required) conflict('请先复核项目价格');
        if (row.collected_fee === null && projectCostNumericToCents(row.approved_cost) !== 0) conflict('请先核实并登记累计实收');
        if (position.checked) conflict('当前账目已核对');
      }
      await tx.query(
        `INSERT INTO project_fee_contacts
           (tenant_id,project_id,actor_user_id,project_version,note,approved,collected,
            remaining,overdue,due_date,review_on,target,promise_on,promise_amount,withdraw_promise,retained)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [row.tenant_id, projectId, scope.userId, row.review_version, input.note, row.approved_cost,
          row.collected_fee, position.remaining, position.overdue ?? '0.00', position.next_due_date,
          input.reviewOn ?? null, input.reviewOn ? position.target : null,
          promise?.on ?? null, promise ? projectCostCentsToNumeric(promise.amount) : null,
          Boolean(input.withdrawPromise), Boolean(input.reviewOn && position.promise_on && !promise && !input.withdrawPromise)],
      );
      const action = promise ? (position.promise_on ? '更新回款承诺' : '登记回款承诺')
        : input.withdrawPromise ? '撤销回款承诺' : input.reviewOn ? '收款跟进' : '核对账目';
      await audit(tx, scope.userId, {
        ...target, action,
        detail: [promise && `${promise.on} 承诺 ${projectCostCentsToNumeric(promise.amount)} 元`,
          input.reviewOn ? '跟进日期 ' + input.reviewOn : '已核对本次账目'].filter(Boolean).join(' · '),
      });
      return;
    }

    let price = row.approved_cost;
    let amount = row.collected_fee;
    let daily = row.fee_per_day;
    let schedule: FeeTerm[] | undefined;
    const previous = projectCostNumericToCents(row.collected_fee) ?? 0;
    const confirmPrice = input.kind === 'billing' && input.approvedCost !== undefined &&
      (input.approvedCost !== projectCostNumericToCents(price) || row.price_review_required);

    if (input.kind === 'billing') {
      if (input.approvedCost !== undefined) price = projectCostCentsToNumeric(input.approvedCost);
      if (input.amount !== undefined) amount = input.amount === null ? null : projectCostCentsToNumeric(input.amount);
      if (input.feePerDay !== undefined) daily = input.feePerDay === null ? null : projectCostCentsToNumeric(input.feePerDay);
      if (!row.is_active) {
        // 历史实收只允许补记零余额，实际资金变化必须用收款或退款流水。
        if (daily !== row.fee_per_day || (amount !== row.collected_fee && !(row.collected_fee === null && amount === '0.00'))) {
          conflict('公司已停用，请通过收款或退款登记资金变化');
        }
        if (confirmPrice && row.approved_cost !== null && !row.price_review_required) conflict('公司已停用，不能修改已核准价格');
      }
      if (amount === null && row.collected_fee !== null) conflict('已有实收金额，请填写累计值，确认为零时填 0');
      if (input.terms !== undefined || confirmPrice) {
        const current = await currentTerms(tx, row.tenant_id, projectId);
        if (!input.terms && current.length && price !== row.approved_cost) {
          conflict('请同步调整账期，分期合计需等于新核准价');
        }
        if (input.terms) {
          const terms = [...input.terms].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
          if (terms.some((term, i) => term.dueDate === terms[i - 1]?.dueDate)) conflict('同一到期日请合并为一期');
          const total = terms.reduce((sum, term) => sum + term.amount, 0);
          if (terms.length && total !== projectCostNumericToCents(price)) conflict('账期金额合计需等于平台核准价');
          const changed = terms.length !== current.length || terms.some((term, i) =>
            term.dueDate !== current[i]?.dueDate || term.amount !== projectCostNumericToCents(current[i]?.amount ?? null));
          if (!row.is_active && changed && (
            !confirmPrice || !current.length || price === row.approved_cost ||
            terms.some(term => !current.some(previousTerm => previousTerm.dueDate === term.dueDate))
          )) {
            conflict('公司已停用，不能新增或重排账期');
          }
          if (!row.is_active && changed && !terms.length && price !== '0.00') conflict('请保留原账期并同步核准金额');
          if (changed) {
            schedule = terms.map((term) => ({ dueDate: term.dueDate, amount: projectCostCentsToNumeric(term.amount) }));
          }
        }
      }
    } else {
      if (input.occurredOn > row.today) conflict('业务日期不能晚于今天');
      if (!row.is_active && input.kind === 'receipt') {
        if (row.approved_cost === null || row.price_review_required) conflict('请先完成历史项目核价');
        if (previous + input.amount > (projectCostNumericToCents(row.approved_cost) ?? 0)) conflict('收款不能超过历史项目未收金额');
      }
      if (input.kind === 'refund') {
        const sources = await refundSources(tx, row);
        const source = sources.find((item) => item.id === input.refundOf);
        if (!source || input.amount > (projectCostNumericToCents(source.available) ?? 0)) conflict('退款超过该笔可退金额');
        if (source.occurredOn && input.occurredOn < source.occurredOn) conflict('退款日期不能早于原收款日期');
      }
      const next = input.kind === 'receipt' ? previous + input.amount : previous - input.amount;
      if (next < 0 || next > PROJECT_COST_MAX_CENTS) conflict('登记后累计实收超出允许范围');
      amount = projectCostCentsToNumeric(next);
    }
    const amountChanged = amount !== row.collected_fee;
    const updateReceipt = amountChanged || daily !== row.fee_per_day;
    if (!confirmPrice && !updateReceipt && !schedule) conflict('收费数据没有变化');
    if (updateReceipt && amount === null && daily === null) conflict('请保留日单价或登记累计实收');
    // 已有版本触发器覆盖实收和日单价字段，单独核价也会刷新版本。
    await tx.query(
      `UPDATE projects SET collected_fee=$3, fee_per_day=$4, approved_cost=$5,
              price_review_required=CASE WHEN $6 THEN false ELSE price_review_required END
       WHERE tenant_id=$1 AND id=$2`,
      [row.tenant_id, projectId, amount, daily, price, confirmPrice],
    );
    if (confirmPrice) {
      await tx.query(
        `INSERT INTO project_fee_records
           (tenant_id,project_id,kind,amount,previous_amount,note,actor_user_id)
         VALUES ($1,$2,'approved',$3,$4,$5,$6)`,
        [row.tenant_id, projectId, price, row.approved_cost, input.note, scope.userId],
      );
    }
    if (updateReceipt) {
      const operation = input.kind === 'billing' ? (amountChanged ? 'adjustment' : 'rate') : input.kind;
      await tx.query(
        `INSERT INTO project_fee_records
           (tenant_id,project_id,kind,amount,previous_amount,fee_per_day,note,actor_user_id,
            operation,occurred_on,refund_of,delta)
         VALUES ($1,$2,'billing',$3,$4,$5,$6,$7,$8,$9,$10,
                 CASE WHEN $8='rate' THEN NULL ELSE $3::numeric-coalesce($4::numeric,0) END)`,
        [row.tenant_id, projectId, amount, row.collected_fee, daily, input.note, scope.userId,
         operation, input.kind === 'billing' ? row.today : input.occurredOn,
         input.kind === 'refund' ? input.refundOf : null],
      );
    }
    if (schedule) {
      await tx.query(
        `INSERT INTO project_fee_records
           (tenant_id,project_id,kind,amount,previous_amount,fee_per_day,note,actor_user_id,operation,occurred_on,schedule)
         VALUES ($1,$2,'billing',$3,$3,$4,$5,$6,'schedule',$7,$8::jsonb)`,
        [row.tenant_id, projectId, amount, daily, input.note, scope.userId, row.today, JSON.stringify(schedule)],
      );
    }
    const changes = [];
    if (confirmPrice) changes.push(`核准价 ${row.approved_cost ?? '未核价'} → ${price}`);
    if (amountChanged) changes.push(`累计实收 ${row.collected_fee ?? '未登记'} → ${amount}`);
    if (daily !== row.fee_per_day) changes.push(`日单价 ${row.fee_per_day ?? '未登记'} → ${daily ?? '未登记'}`);
    if (schedule) changes.push(`账期 ${schedule.length} 期`);
    if (input.kind !== 'billing') changes.push(input.occurredOn + ' · ' + projectCostCentsToNumeric(input.amount) + ' 元');
    await audit(tx, scope.userId, {
      ...target, action: { billing: '调整收费', receipt: '登记收款', refund: '登记退款' }[input.kind],
      detail: changes.join(' · '),
    });
  });
}

interface PlatformProjectEventRow {
  id: string;
  from_status: ProjectStatus;
  to_status: ProjectStatus;
  actor_name: string | null;
  actor_scope: ProjectStatusActorScope;
  reason: string | null;
  at: Date;
}

export async function projectReviewEvents(db: Db, tenantId: string, projectId: string) {
  const eventResult = await db.query<PlatformProjectEventRow>(
    `SELECT e.id,
            e.from_status,
            e.to_status,
            COALESCE(platform_user.display_name, member_user.display_name) AS actor_name,
            e.actor_scope,
            e.reason,
            e.at
     FROM project_lifecycle_events e
     LEFT JOIN users platform_user ON platform_user.id = e.actor_user_id
     LEFT JOIN tenant_members tm
       ON tm.tenant_id = e.tenant_id AND tm.id = e.actor_member_id
     LEFT JOIN users member_user ON member_user.id = tm.user_id
     WHERE e.tenant_id = $1 AND e.project_id = $2
     ORDER BY e.at, e.id`,
    [tenantId, projectId],
  );

  return eventResult.rows.map((event) => ({
    id: event.id,
    fromStatus: event.from_status,
    toStatus: event.to_status,
    actorName: event.actor_name,
    actorScope: event.actor_scope,
    reason: event.reason,
    at: event.at,
  }));
}
