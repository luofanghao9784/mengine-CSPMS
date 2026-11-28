export {
  FULL_MASK_POLICY,
  FULL_MASK_TEXT,
  ID_CARD_POLICY,
  NAME_POLICY,
  PHONE_POLICY,
  redact,
  redactForLog,
  redactIdCard,
  redactName,
  redactPhone,
  redactRecord,
} from './redact.js';
export type {
  FieldPolicy,
  FieldPolicyMap,
  FullPolicy,
  KeepEndsPolicy,
  RedactContext,
  RedactPolicy,
} from './redact.js';

export { RoleMatrixError, defineRoleMatrix } from './role-matrix.js';
export type {
  RoleMatrix,
  RoleMatrixCase,
  RoleMatrixConfig,
  RoleMatrixEffect,
  RoleMatrixRow,
} from './role-matrix.js';
