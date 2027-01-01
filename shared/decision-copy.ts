// MCP clients need not advertise a locale. Keep security-sensitive labels
// bilingual and stable across the two POSTs of a form.
export const decisionCopy = {
  permission: ['权限', 'Permission'],
  deny: ['拒绝', 'Deny'],
  allow: ['仅允许本次', 'Allow once'],
  approve: ['同意方案', 'Approve plan'],
  other: ['自行填写', 'Other'],
  optional: ['留空稍后处理', 'Leave blank to defer'],
} as const

export function decisionLabel(key: keyof typeof decisionCopy) {
  return decisionCopy[key].join(' / ')
}
