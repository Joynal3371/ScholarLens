import type { CreateDepartmentInput } from './departmentStore';

export interface DesignatedDepartmentOwner {
  universityName: string;
  departmentName: string;
  ownerEmail: string;
  ownerUid: string;
  ownerName: string;
}

export const DESIGNATED_DEPARTMENT_OWNERS: DesignatedDepartmentOwner[] = [
  {
    universityName: 'University of Liberal Arts Bangladesh',
    departmentName: 'Department of Electrical and Electronic Engineering',
    ownerEmail: 'mdsaimon3371@gmail.com',
    ownerUid: 'qyswngTMSoY97qWQNlLLQjVWq7E2',
    ownerName: 'Joynal Abadin',
  },
];

/**
 * Automatic server-side department seeding is intentionally disabled so
 * user-managed departments are never duplicated or recreated after rename/deletion.
 */
export const PRE_REGISTERED_DEPARTMENTS: CreateDepartmentInput[] = [];
