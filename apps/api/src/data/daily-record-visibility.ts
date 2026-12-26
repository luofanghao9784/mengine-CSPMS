/** 只有填报人可见草稿。已生效记录对项目读者公开，其余状态仅本人和有审批查看权的成员可见。 */
export function dailyRecordVisibility(userParam: string, canReview: boolean) {
  const shared = canReview ? "d.status <> 'draft'" : "d.status = 'approved'";
  return `(d.created_by_user_id = ${userParam} OR ${shared})`;
}

export interface RecordReader {
  readonly userId: string;
  readonly permissions: readonly string[];
}
