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
    universityName: 'University of Liberal Arts Bangladesh (ULAB)',
    departmentName: 'Department of Electrical and Electronic Engineering (EEE)',
    ownerEmail: 'mdsaimon3371@gmail.com',
    ownerUid: 'qyswngTMSoY97qWQNlLLQjVWq7E2',
    ownerName: 'Joynal Abadin',
  },
];

/**
 * Officially pre-registered academic departments sourced directly from verified
 * university faculty directories and live-verified Google Scholar profiles.
 */
export const PRE_REGISTERED_DEPARTMENTS: CreateDepartmentInput[] = [
  {
    departmentName: 'Department of Electrical and Electronic Engineering (EEE)',
    universityName: 'University of Liberal Arts Bangladesh (ULAB)',
    logoUrl: 'https://eee.ulab.edu.bd/sites/all/themes/sloth/img/ulab-logo-new-1.svg',
    country: 'Bangladesh',
    city: 'Dhaka',
    website: 'https://eee.ulab.edu.bd/people/eee-faculty',
    ownerUid: 'qyswngTMSoY97qWQNlLLQjVWq7E2',
    ownerName: 'Joynal Abadin',
    faculty: [
      {
        scholarUserId: 'be8uiCkAAAAJ',
        name: 'ASM Shihavuddin, PhD',
        designation: 'Professor & Head',
        affiliation: 'Department of EEE, University of Liberal Arts Bangladesh (ULAB)',
        scholarUrl: 'https://scholar.google.com/citations?user=be8uiCkAAAAJ&hl=en',
      },
      {
        scholarUserId: 'aoMPQTUAAAAJ',
        name: 'Prof. Muhammad Golam Kibria, PhD, SMIEEE',
        designation: 'Professor & Dean',
        affiliation: 'School of Science & Engineering, University of Liberal Arts Bangladesh (ULAB)',
        scholarUrl: 'https://scholar.google.com/citations?user=aoMPQTUAAAAJ&hl=en',
      },
      {
        scholarUserId: 'nDO-aawAAAAJ',
        name: 'Ifat Al Baqee, PhD',
        designation: 'Associate Professor',
        affiliation: 'Department of EEE, University of Liberal Arts Bangladesh (ULAB)',
        scholarUrl: 'https://scholar.google.com/citations?user=nDO-aawAAAAJ&hl=en',
      },
      {
        scholarUserId: 'jPOF1y0AAAAJ',
        name: 'Md. Ashraful Haque, PhD',
        designation: 'Associate Professor',
        affiliation: 'Department of EEE, University of Liberal Arts Bangladesh (ULAB)',
        scholarUrl: 'https://scholar.google.com/citations?user=jPOF1y0AAAAJ&hl=en',
      },
      {
        scholarUserId: 'l_OkK7IAAAAJ',
        name: 'M.M. Naushad Ali',
        designation: 'Assistant Professor',
        affiliation: 'Department of EEE, University of Liberal Arts Bangladesh (ULAB)',
        scholarUrl: 'https://scholar.google.com/citations?user=l_OkK7IAAAAJ&hl=en',
      },
      {
        scholarUserId: '4dV1TGEAAAAJ',
        name: 'Mainul Haque',
        designation: 'Senior Lecturer',
        affiliation: 'Department of EEE, University of Liberal Arts Bangladesh (ULAB)',
        scholarUrl: 'https://scholar.google.com/citations?user=4dV1TGEAAAAJ&hl=en',
      },
      {
        scholarUserId: 'cvKcdi4AAAAJ',
        name: 'A. O. M. Shamsuddoha',
        designation: 'Lecturer',
        affiliation: 'Department of EEE, University of Liberal Arts Bangladesh (ULAB)',
        scholarUrl: 'https://scholar.google.com/citations?user=cvKcdi4AAAAJ&hl=en',
      },
      {
        scholarUserId: 'hNV0EuYAAAAJ',
        name: 'Rukhsana Choudhury',
        designation: 'Lecturer (On Leave)',
        affiliation: 'Department of EEE, University of Liberal Arts Bangladesh (ULAB)',
        scholarUrl: 'https://scholar.google.com/citations?user=hNV0EuYAAAAJ&hl=en',
      },
      {
        scholarUserId: 'G3NPr5EAAAAJ',
        name: 'Abdullah Md. Zobayer',
        designation: 'Lecturer',
        affiliation: 'Department of EEE, University of Liberal Arts Bangladesh (ULAB)',
        scholarUrl: 'https://scholar.google.com/citations?user=G3NPr5EAAAAJ&hl=en',
      },
      {
        scholarUserId: 'kvILV6YAAAAJ',
        name: 'Md. Monzurul Haque',
        designation: 'Lecturer',
        affiliation: 'Department of EEE, University of Liberal Arts Bangladesh (ULAB)',
        scholarUrl: 'https://scholar.google.com/citations?user=kvILV6YAAAAJ&hl=en',
      },
      {
        scholarUserId: 'bMEGm3wAAAAJ',
        name: 'Md. Imran Hossain',
        designation: 'Lecturer',
        affiliation: 'Department of EEE, University of Liberal Arts Bangladesh (ULAB)',
        scholarUrl: 'https://scholar.google.com/citations?user=bMEGm3wAAAAJ&hl=en',
      },
      {
        scholarUserId: 'D9EGbaMAAAAJ',
        name: 'Atik Jawad',
        designation: 'Senior Lecturer (On Leave)',
        affiliation: 'Department of EEE, University of Liberal Arts Bangladesh (ULAB)',
        scholarUrl: 'https://scholar.google.com/citations?user=D9EGbaMAAAAJ&hl=en',
      },
      {
        scholarUserId: 'j-zfUj8AAAAJ',
        name: 'Md. Zesun Ahmed Mia',
        designation: 'Lecturer (On Leave)',
        affiliation: 'Department of EEE, University of Liberal Arts Bangladesh (ULAB)',
        scholarUrl: 'https://scholar.google.com/citations?user=j-zfUj8AAAAJ&hl=en',
      },
      {
        scholarUserId: '4H9GwRYAAAAJ',
        name: 'Bashirul Azam Biswas',
        designation: 'Lecturer (On Leave)',
        affiliation: 'Department of EEE, University of Liberal Arts Bangladesh (ULAB)',
        scholarUrl: 'https://scholar.google.com/citations?user=4H9GwRYAAAAJ&hl=en',
      },
      {
        scholarUserId: 'qXST63wAAAAJ',
        name: 'Ashfaque E Alam',
        designation: 'Lecturer (On Leave)',
        affiliation: 'Department of EEE, University of Liberal Arts Bangladesh (ULAB)',
        scholarUrl: 'https://scholar.google.com/citations?user=qXST63wAAAAJ&hl=en',
      },
      {
        scholarUserId: 'iiQMAo4AAAAJ',
        name: 'Faysal Hakim',
        designation: 'Lecturer (On Leave)',
        affiliation: 'Department of EEE, University of Liberal Arts Bangladesh (ULAB)',
        scholarUrl: 'https://scholar.google.com/citations?user=iiQMAo4AAAAJ&hl=en',
      },
    ],
  },
];
