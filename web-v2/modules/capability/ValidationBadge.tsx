import type { EmployeeStatus } from './types';

const labels: Record<EmployeeStatus, string> = {
  new: '新建', validating: '验证中', verified: '已验证', disabled: '未启用',
};
const employeeLabels: Record<EmployeeStatus, string> = {
  new: '未运行', validating: '尚未通过验收', verified: '已验证', disabled: '未启用',
};
const badgeClasses = { new: 'new', validating: 'connecting', verified: 'accepted', disabled: 'new' };

export function ValidationBadge({ status, scene, employee = false }: { status: EmployeeStatus; scene?: string; employee?: boolean }) {
  return <span className={`studio-workflow-badge ${badgeClasses[status]}`}>
    {(employee ? employeeLabels : labels)[status]}{status === 'verified' && scene ? ` · ${scene}` : ''}
  </span>;
}
