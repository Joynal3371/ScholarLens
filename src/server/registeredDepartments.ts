import type { CreateDepartmentInput } from './departmentStore';

export interface DesignatedDepartmentOwner {
  universityName: string;
  departmentName: string;
  ownerEmail: string;
  ownerUid?: string;
  pendingOwnerUid?: string;
  previousOwnerUids?: string[];
  ownerName: string;
}

export const DESIGNATED_DEPARTMENT_OWNERS: DesignatedDepartmentOwner[] = [
  {
    universityName: 'University of Liberal Arts Bangladesh',
    departmentName: 'Department of Electrical and Electronic Engineering',
    ownerEmail: 'shihav.uddin@ulab.edu.bd',
    ownerUid: '',
    pendingOwnerUid: 'pending_shihav_uddin_ulab_edu_bd',
    previousOwnerUids: ['qyswngTMSoY97qWQNlLLQjVWq7E2'],
    ownerName: 'ASM Shihavuddin',
  },
  {
    universityName: 'Green University of Bangladesh',
    departmentName: 'Department of Electrical and Electronic Engineering',
    ownerEmail: 'mdsaimon3371@gmail.com',
    ownerUid: '',
    pendingOwnerUid: 'pending_mdsaimon3371_gmail_com',
    ownerName: 'Md Saimon',
  },
];

/**
 * Automatic server-side department seeding is intentionally disabled so
 * user-managed departments are never duplicated or recreated after rename/deletion.
 */
export const PRE_REGISTERED_DEPARTMENTS: CreateDepartmentInput[] = [];
