import fs from 'fs';
import path from 'path';
import {
  DepartmentFacultyRecord,
  DepartmentSummary,
  isSameDepartmentIdentity,
  slugifyDepartmentId,
} from '../utils/departmentAnalytics';
import { fromFirestoreFields, toFirestoreValue } from './orcidAuth';

export interface CreateDepartmentInput {
  departmentName: string;
  universityName: string;
  logoUrl?: string;
  country?: string;
  city?: string;
  website?: string;
  ownerUid: string;
  ownerName: string;
  faculty: Array<{
    scholarUserId: string;
    name: string;
    designation?: string;
    affiliation?: string;
    avatarUrl?: string;
    scholarUrl?: string;
  }>;
}

export interface UpdateDepartmentInput {
  departmentName?: string;
  universityName?: string;
  logoUrl?: string;
  country?: string;
  city?: string;
  website?: string;
}

export class DepartmentValidationError extends Error {
  public readonly statusCode = 400;
}

export class DepartmentForbiddenError extends Error {
  public readonly statusCode = 403;
}

export class DepartmentNotFoundError extends Error {
  public readonly statusCode = 404;
}

export class DepartmentConflictError extends Error {
  public readonly statusCode = 409;
}

interface MirrorData {
  departments: Record<string, DepartmentSummary>;
  faculty: Record<string, Record<string, DepartmentFacultyRecord>>;
}

export class DepartmentStore {
  private readonly firestoreDocBase: string;
  private readonly getBridgeToken: () => Promise<string | null>;
  private readonly mirrorFilePath: string;
  private readonly mirror: MirrorData = { departments: {}, faculty: {} };
  private listCache: { timestamp: number; items: DepartmentSummary[] } | null = null;
  private readonly listCacheTtlMs = 60 * 1000;

  constructor(options: {
    firestoreDocBase: string;
    getBridgeToken: () => Promise<string | null>;
    mirrorFilePath?: string;
  }) {
    this.firestoreDocBase = options.firestoreDocBase.replace(/\/$/, '');
    this.getBridgeToken = options.getBridgeToken;
    this.mirrorFilePath =
      options.mirrorFilePath ||
      path.join(process.cwd(), 'src/data/departmentsStore.json');
    this.loadMirrorFromDisk();
  }

  private loadMirrorFromDisk(): void {
    try {
      if (fs.existsSync(this.mirrorFilePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.mirrorFilePath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          if (parsed.departments && typeof parsed.departments === 'object') {
            this.mirror.departments = parsed.departments;
          }
          if (parsed.faculty && typeof parsed.faculty === 'object') {
            this.mirror.faculty = parsed.faculty;
          }
        }
      }
    } catch {
      // Ignore corrupt or unavailable disk mirror
    }
  }

  private persistMirrorToDisk(): void {
    try {
      const dir = path.dirname(this.mirrorFilePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.mirrorFilePath, JSON.stringify(this.mirror, null, 2), 'utf8');
    } catch {
      // Serverless environments like Vercel may have read-only fs
    }
  }

  private invalidateListCache(): void {
    this.listCache = null;
  }

  public findFacultyByScholarId(scholarUserId: string): {
    name: string;
    affiliation: string;
    universityName: string;
  } | null {
    const cleanId = String(scholarUserId || '').trim();
    if (!cleanId) return null;
    for (const [deptId, facMap] of Object.entries(this.mirror.faculty || {})) {
      if (!this.mirror.departments?.[deptId]) continue;
      const fac = facMap?.[cleanId];
      if (fac && fac.name) {
        const dept = this.mirror.departments[deptId];
        return {
          name: fac.name,
          affiliation: fac.affiliation || dept?.universityName || '',
          universityName: dept?.universityName || '',
        };
      }
    }
    return null;
  }

  private async upsertFirestoreDoc(docPath: string, data: Record<string, unknown>): Promise<boolean> {
    try {
      const token = await this.getBridgeToken();
      if (!token) return false;
      const fields: Record<string, any> = {};
      for (const [k, v] of Object.entries(data)) {
        if (v !== undefined) fields[k] = toFirestoreValue(v);
      }
      const resp = await fetch(`${this.firestoreDocBase}/${docPath}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fields }),
      });
      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        console.warn(`[DepartmentStore] Firestore PATCH ${docPath} failed (${resp.status}):`, text.slice(0, 200));
        return false;
      }
      return true;
    } catch (err) {
      console.warn(`[DepartmentStore] Firestore PATCH ${docPath} error:`, err);
      return false;
    }
  }

  private async getFirestoreDoc(docPath: string): Promise<Record<string, unknown> | null | 'UNAVAILABLE'> {
    try {
      const token = await this.getBridgeToken();
      if (!token) return 'UNAVAILABLE';
      const resp = await fetch(`${this.firestoreDocBase}/${docPath}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resp.status === 404) return null;
      if (!resp.ok) return 'UNAVAILABLE';
      const doc = (await resp.json()) as { fields?: Record<string, any> };
      return fromFirestoreFields(doc.fields);
    } catch {
      return 'UNAVAILABLE';
    }
  }

  private async listFirestoreCollection(collectionPath: string): Promise<Array<{ id: string; data: Record<string, unknown> }> | 'UNAVAILABLE'> {
    try {
      const token = await this.getBridgeToken();
      if (!token) return 'UNAVAILABLE';
      const resp = await fetch(`${this.firestoreDocBase}/${collectionPath}?pageSize=200`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resp.status === 404) return [];
      if (!resp.ok) return 'UNAVAILABLE';
      const json = (await resp.json()) as { documents?: Array<{ name: string; fields?: Record<string, any> }> };
      const docs = Array.isArray(json.documents) ? json.documents : [];
      return docs.map((d) => ({
        id: String(d.name || '').split('/').pop() || '',
        data: fromFirestoreFields(d.fields),
      }));
    } catch {
      return 'UNAVAILABLE';
    }
  }

  private async deleteFirestoreDoc(docPath: string): Promise<boolean> {
    try {
      const token = await this.getBridgeToken();
      if (!token) return false;
      const resp = await fetch(`${this.firestoreDocBase}/${docPath}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      return resp.ok || resp.status === 404;
    } catch {
      return false;
    }
  }

  private sanitizeLogoUrl(raw?: string): string {
    const val = String(raw || '').trim();
    if (!val) return '';
    if (
      val.startsWith('https://') ||
      val.startsWith('http://') ||
      val.startsWith('data:image/') ||
      val.startsWith('/api/') ||
      val.startsWith('/assets/')
    ) {
      return val.slice(0, 150000);
    }
    return '';
  }

  private mapRawDepartment(raw: Record<string, unknown>, idFallback: string): DepartmentSummary {
    const logoUrl =
      typeof raw.logoUrl === 'string' ? this.sanitizeLogoUrl(raw.logoUrl) : '';
    return {
      departmentId: String(raw.departmentId || idFallback),
      departmentName: String(raw.departmentName || '').trim(),
      universityName: String(raw.universityName || '').trim(),
      ...(logoUrl ? { logoUrl } : {}),
      ...(typeof raw.country === 'string' && raw.country ? { country: raw.country } : {}),
      ...(typeof raw.city === 'string' && raw.city ? { city: raw.city } : {}),
      ...(typeof raw.website === 'string' && raw.website ? { website: raw.website } : {}),
      ownerUid: String(raw.ownerUid || ''),
      ownerName: String(raw.ownerName || 'Department Admin'),
      facultyCount: Number(raw.facultyCount || 0),
      createdAt: String(raw.createdAt || new Date().toISOString()),
      updatedAt: String(raw.updatedAt || raw.createdAt || new Date().toISOString()),
    };
  }

  private mapRawFaculty(raw: Record<string, unknown>, idFallback: string, deptId: string): DepartmentFacultyRecord {
    return {
      scholarUserId: String(raw.scholarUserId || idFallback),
      departmentId: String(raw.departmentId || deptId),
      ...(typeof raw.ownerUid === 'string' && raw.ownerUid ? { ownerUid: raw.ownerUid } : {}),
      name: String(raw.name || idFallback).trim(),
      ...(typeof raw.designation === 'string' && raw.designation ? { designation: raw.designation } : {}),
      ...(typeof raw.affiliation === 'string' && raw.affiliation ? { affiliation: raw.affiliation } : {}),
      ...(typeof raw.avatarUrl === 'string' && raw.avatarUrl ? { avatarUrl: raw.avatarUrl } : {}),
      ...(typeof raw.scholarUrl === 'string' && raw.scholarUrl ? { scholarUrl: raw.scholarUrl } : {}),
      ...(typeof raw.addedByUid === 'string' && raw.addedByUid ? { addedByUid: raw.addedByUid } : {}),
      ...(typeof raw.addedAt === 'string' && raw.addedAt ? { addedAt: raw.addedAt } : {}),
      ...(typeof raw.updatedAt === 'string' && raw.updatedAt ? { updatedAt: raw.updatedAt } : {}),
      ...(typeof raw.sortOrder === 'number' && Number.isFinite(raw.sortOrder)
        ? { sortOrder: Math.max(0, Math.min(500, Math.trunc(raw.sortOrder))) }
        : {}),
    };
  }

  async listDepartments(query?: string): Promise<DepartmentSummary[]> {
    const q = String(query || '').trim().toLowerCase();
    let withFaculty: DepartmentSummary[];

    if (
      this.listCache &&
      Date.now() - this.listCache.timestamp < this.listCacheTtlMs
    ) {
      withFaculty = this.listCache.items;
    } else {
      const remote = await this.listFirestoreCollection('departments');
      let departments: DepartmentSummary[];

      if (remote !== 'UNAVAILABLE') {
        departments = remote
          .map((row) => this.mapRawDepartment(row.data, row.id))
          .filter((d) => d.departmentId && d.departmentName && d.universityName);
        const nextMirror: Record<string, DepartmentSummary> = {};
        for (const d of departments) {
          nextMirror[d.departmentId] = d;
        }
        this.mirror.departments = nextMirror;
        this.persistMirrorToDisk();
      } else {
        departments = Object.values(this.mirror.departments);
      }

      // Attach cached/available faculty previews so search matches faculty names/IDs too
      withFaculty = await Promise.all(
        departments.map(async (dept) => {
          const fac = await this.listDepartmentFaculty(dept.departmentId);
          return {
            ...dept,
            facultyCount: fac.length || dept.facultyCount,
            faculty: fac,
          };
        })
      );

      this.listCache = {
        timestamp: Date.now(),
        items: withFaculty,
      };
    }

    const filtered = q
      ? withFaculty.filter((d) => {
          const hay = [
            d.departmentName,
            d.universityName,
            d.country,
            d.city,
            ...(d.faculty || []).flatMap((f) => [f.name, f.scholarUserId, f.designation]),
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          return hay.includes(q);
        })
      : withFaculty;

    return [...filtered].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getDepartment(departmentId: string): Promise<DepartmentSummary | null> {
    const cleanId = departmentId.trim();
    if (!/^[a-zA-Z0-9_-]{2,128}$/.test(cleanId)) return null;

    const remote = await this.getFirestoreDoc(`departments/${encodeURIComponent(cleanId)}`);
    let dept: DepartmentSummary | null = null;

    if (remote && remote !== 'UNAVAILABLE') {
      dept = this.mapRawDepartment(remote, cleanId);
      this.mirror.departments[cleanId] = dept;
    } else if (remote === 'UNAVAILABLE') {
      dept = this.mirror.departments[cleanId] || null;
    } else {
      delete this.mirror.departments[cleanId];
      return null;
    }

    if (!dept) return null;
    const faculty = await this.listDepartmentFaculty(cleanId);
    return {
      ...dept,
      facultyCount: faculty.length,
      faculty,
    };
  }

  private sortFacultyList(list: DepartmentFacultyRecord[]): DepartmentFacultyRecord[] {
    if (!list.some((f) => typeof f.sortOrder === 'number' && Number.isFinite(f.sortOrder))) {
      return list;
    }
    return [...list].sort((a, b) => {
      const orderA =
        typeof a.sortOrder === 'number' && Number.isFinite(a.sortOrder)
          ? a.sortOrder
          : Number.MAX_SAFE_INTEGER;
      const orderB =
        typeof b.sortOrder === 'number' && Number.isFinite(b.sortOrder)
          ? b.sortOrder
          : Number.MAX_SAFE_INTEGER;
      return orderA - orderB;
    });
  }

  async listDepartmentFaculty(departmentId: string): Promise<DepartmentFacultyRecord[]> {
    const cleanId = departmentId.trim();
    if (!cleanId) return [];
    const remote = await this.listFirestoreCollection(
      `departments/${encodeURIComponent(cleanId)}/faculty`
    );
    if (remote !== 'UNAVAILABLE') {
      const list = this.sortFacultyList(
        remote
          .map((row) => this.mapRawFaculty(row.data, row.id, cleanId))
          .filter((f) => Boolean(f.scholarUserId))
      );
      const map: Record<string, DepartmentFacultyRecord> = {};
      for (const f of list) map[f.scholarUserId] = f;
      this.mirror.faculty[cleanId] = map;
      this.persistMirrorToDisk();
      return list;
    }
    return this.sortFacultyList(Object.values(this.mirror.faculty[cleanId] || {}));
  }

  async findDuplicateDepartment(
    universityName: string,
    departmentName: string,
    excludeDepartmentId?: string
  ): Promise<DepartmentSummary | null> {
    const cleanUni = String(universityName || '').trim();
    const cleanDept = String(departmentName || '').trim();
    if (!cleanUni || !cleanDept) return null;

    const remote = await this.listFirestoreCollection('departments');
    let departments: DepartmentSummary[];
    if (remote !== 'UNAVAILABLE') {
      departments = remote
        .map((row) => this.mapRawDepartment(row.data, row.id))
        .filter((d) => d.departmentId && d.departmentName && d.universityName);
      const nextMirror: Record<string, DepartmentSummary> = {};
      for (const d of departments) {
        nextMirror[d.departmentId] = d;
      }
      this.mirror.departments = nextMirror;
    } else {
      departments = Object.values(this.mirror.departments);
    }

    const candidate = { universityName: cleanUni, departmentName: cleanDept };
    return (
      departments.find(
        (d) =>
          d.departmentId !== excludeDepartmentId &&
          isSameDepartmentIdentity(d, candidate)
      ) || null
    );
  }

  async createDepartment(input: CreateDepartmentInput): Promise<DepartmentSummary> {
    const departmentName = String(input.departmentName || '').trim().slice(0, 160);
    const universityName = String(input.universityName || '').trim().slice(0, 180);
    if (departmentName.length < 2) {
      throw new DepartmentValidationError('Department name must be at least 2 characters.');
    }
    if (universityName.length < 2) {
      throw new DepartmentValidationError('University name must be at least 2 characters.');
    }

    const ownerUid = String(input.ownerUid || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
    if (!ownerUid) {
      throw new DepartmentValidationError('Valid owner UID is required.');
    }

    const dedupFaculty = new Map<string, CreateDepartmentInput['faculty'][number]>();
    for (const f of input.faculty || []) {
      const sid = String(f.scholarUserId || '').trim();
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(sid)) continue;
      if (!dedupFaculty.has(sid)) dedupFaculty.set(sid, { ...f, scholarUserId: sid });
    }
    if (dedupFaculty.size === 0) {
      throw new DepartmentValidationError('Add at least one valid Google Scholar faculty profile.');
    }
    if (dedupFaculty.size > 500) {
      throw new DepartmentValidationError('Departments may link up to 500 faculty profiles.');
    }

    const duplicate = await this.findDuplicateDepartment(universityName, departmentName);
    if (duplicate) {
      throw new DepartmentConflictError(
        `"${duplicate.departmentName}" at "${duplicate.universityName}" is already registered. Please delete the existing department registration before creating a new one.`
      );
    }

    const departmentId = slugifyDepartmentId(universityName, departmentName);
    const nowIso = new Date().toISOString();

    const sanitizedLogo = this.sanitizeLogoUrl(input.logoUrl);
    const deptDoc: DepartmentSummary = {
      departmentId,
      departmentName,
      universityName,
      ...(sanitizedLogo ? { logoUrl: sanitizedLogo } : {}),
      ...(input.country?.trim() ? { country: input.country.trim().slice(0, 100) } : {}),
      ...(input.city?.trim() ? { city: input.city.trim().slice(0, 100) } : {}),
      ...(input.website?.trim() ? { website: input.website.trim().slice(0, 300) } : {}),
      ownerUid,
      ownerName: String(input.ownerName || 'Department Coordinator').trim().slice(0, 160),
      facultyCount: dedupFaculty.size,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const { faculty: _ignored, ...firestoreDeptPayload } = deptDoc;
    await this.upsertFirestoreDoc(`departments/${encodeURIComponent(departmentId)}`, firestoreDeptPayload);
    this.mirror.departments[departmentId] = deptDoc;
    this.mirror.faculty[departmentId] = {};

    const createdFaculty: DepartmentFacultyRecord[] = [];
    for (const f of dedupFaculty.values()) {
      const facDoc: DepartmentFacultyRecord = {
        scholarUserId: f.scholarUserId,
        departmentId,
        ownerUid,
        name: String(f.name || f.scholarUserId).trim().slice(0, 160),
        ...(f.designation?.trim() ? { designation: f.designation.trim().slice(0, 120) } : {}),
        ...(f.affiliation?.trim() ? { affiliation: f.affiliation.trim().slice(0, 220) } : {}),
        ...(f.avatarUrl?.trim() ? { avatarUrl: f.avatarUrl.trim().slice(0, 1500) } : {}),
        ...(f.scholarUrl?.trim() ? { scholarUrl: f.scholarUrl.trim().slice(0, 500) } : {}),
        addedByUid: ownerUid,
        addedAt: nowIso,
        updatedAt: nowIso,
      };
      await this.upsertFirestoreDoc(
        `departments/${encodeURIComponent(departmentId)}/faculty/${encodeURIComponent(facDoc.scholarUserId)}`,
        { ...facDoc }
      );
      this.mirror.faculty[departmentId][facDoc.scholarUserId] = facDoc;
      createdFaculty.push(facDoc);
    }

    this.persistMirrorToDisk();
    this.invalidateListCache();
    return { ...deptDoc, faculty: createdFaculty };
  }

  async updateDepartment(
    departmentId: string,
    actorUid: string,
    updates: UpdateDepartmentInput
  ): Promise<DepartmentSummary> {
    const existing = await this.getDepartment(departmentId);
    if (!existing) {
      throw new DepartmentNotFoundError('Department not found.');
    }
    if (existing.ownerUid !== actorUid) {
      throw new DepartmentForbiddenError('Only the department creator can update department details.');
    }

    const nowIso = new Date().toISOString();
    const nextLogoUrl =
      updates.logoUrl !== undefined
        ? this.sanitizeLogoUrl(updates.logoUrl)
        : existing.logoUrl;

    const nextDeptBase: DepartmentSummary = {
      departmentId: existing.departmentId,
      departmentName:
        updates.departmentName !== undefined && updates.departmentName.trim().length >= 2
          ? updates.departmentName.trim().slice(0, 160)
          : existing.departmentName,
      universityName:
        updates.universityName !== undefined && updates.universityName.trim().length >= 2
          ? updates.universityName.trim().slice(0, 180)
          : existing.universityName,
      ...(nextLogoUrl ? { logoUrl: nextLogoUrl } : {}),
      ...(updates.country !== undefined
        ? updates.country.trim()
          ? { country: updates.country.trim().slice(0, 100) }
          : {}
        : existing.country
        ? { country: existing.country }
        : {}),
      ...(updates.city !== undefined
        ? updates.city.trim()
          ? { city: updates.city.trim().slice(0, 100) }
          : {}
        : existing.city
        ? { city: existing.city }
        : {}),
      ...(updates.website !== undefined
        ? updates.website.trim()
          ? { website: updates.website.trim().slice(0, 300) }
          : {}
        : existing.website
        ? { website: existing.website }
        : {}),
      ownerUid: existing.ownerUid,
      ownerName: existing.ownerName,
      facultyCount: existing.facultyCount,
      createdAt: existing.createdAt,
      updatedAt: nowIso,
    };

    const duplicate = await this.findDuplicateDepartment(
      nextDeptBase.universityName,
      nextDeptBase.departmentName,
      existing.departmentId
    );
    if (duplicate) {
      throw new DepartmentConflictError(
        `"${duplicate.departmentName}" at "${duplicate.universityName}" is already registered. Please delete the existing department registration before renaming to the same department.`
      );
    }

    await this.upsertFirestoreDoc(
      `departments/${encodeURIComponent(existing.departmentId)}`,
      { ...nextDeptBase }
    );
    this.mirror.departments[existing.departmentId] = nextDeptBase;
    this.persistMirrorToDisk();
    this.invalidateListCache();
    return { ...nextDeptBase, faculty: existing.faculty };
  }

  async addFacultyMember(
    departmentId: string,
    actorUid: string,
    member: {
      scholarUserId: string;
      name: string;
      designation?: string;
      affiliation?: string;
      avatarUrl?: string;
      scholarUrl?: string;
    }
  ): Promise<DepartmentSummary> {
    const existing = await this.getDepartment(departmentId);
    if (!existing) {
      throw new DepartmentNotFoundError('Department not found.');
    }
    if (existing.ownerUid !== actorUid) {
      throw new DepartmentForbiddenError('Only the department creator can add faculty members.');
    }

    const sid = String(member.scholarUserId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(sid)) {
      throw new DepartmentValidationError('Valid Google Scholar User ID is required.');
    }

    const currentFaculty = existing.faculty || [];
    if (currentFaculty.length >= 500 && !currentFaculty.some((f) => f.scholarUserId === sid)) {
      throw new DepartmentValidationError('Maximum department faculty capacity reached.');
    }

    const nowIso = new Date().toISOString();
    const prevMember = currentFaculty.find((f) => f.scholarUserId === sid);
    const hasCustomOrder = currentFaculty.some((f) => typeof f.sortOrder === 'number');
    const maxSortOrder = currentFaculty.reduce(
      (max, f) => (typeof f.sortOrder === 'number' && f.sortOrder > max ? f.sortOrder : max),
      -1
    );
    const nextSortOrder =
      typeof prevMember?.sortOrder === 'number'
        ? prevMember.sortOrder
        : hasCustomOrder
        ? Math.min(500, maxSortOrder + 1)
        : undefined;
    const facDoc: DepartmentFacultyRecord = {
      scholarUserId: sid,
      departmentId: existing.departmentId,
      ownerUid: existing.ownerUid,
      name: String(member.name || sid).trim().slice(0, 160),
      ...(member.designation?.trim() ? { designation: member.designation.trim().slice(0, 120) } : {}),
      ...(member.affiliation?.trim() ? { affiliation: member.affiliation.trim().slice(0, 220) } : {}),
      ...(member.avatarUrl?.trim() ? { avatarUrl: member.avatarUrl.trim().slice(0, 1500) } : {}),
      ...(member.scholarUrl?.trim() ? { scholarUrl: member.scholarUrl.trim().slice(0, 500) } : {}),
      ...(typeof nextSortOrder === 'number' ? { sortOrder: nextSortOrder } : {}),
      addedByUid: prevMember?.addedByUid || actorUid,
      addedAt: prevMember?.addedAt || nowIso,
      updatedAt: nowIso,
    };

    await this.upsertFirestoreDoc(
      `departments/${encodeURIComponent(existing.departmentId)}/faculty/${encodeURIComponent(sid)}`,
      { ...facDoc }
    );
    if (!this.mirror.faculty[existing.departmentId]) {
      this.mirror.faculty[existing.departmentId] = {};
    }
    this.mirror.faculty[existing.departmentId][sid] = facDoc;

    const updatedFaculty = prevMember
      ? currentFaculty.map((f) => (f.scholarUserId === sid ? facDoc : f))
      : [...currentFaculty, facDoc];

    const updatedDept: DepartmentSummary = {
      ...existing,
      facultyCount: updatedFaculty.length,
      updatedAt: nowIso,
    };
    const { faculty: _fac, ...firestoreDeptPayload } = updatedDept;
    await this.upsertFirestoreDoc(
      `departments/${encodeURIComponent(existing.departmentId)}`,
      firestoreDeptPayload
    );
    this.mirror.departments[existing.departmentId] = updatedDept;
    this.persistMirrorToDisk();
    this.invalidateListCache();

    return { ...updatedDept, faculty: updatedFaculty };
  }

  async addFacultyMembersBatch(
    departmentId: string,
    actorUid: string,
    members: Array<{
      scholarUserId: string;
      name: string;
      designation?: string;
      affiliation?: string;
      avatarUrl?: string;
      scholarUrl?: string;
    }>
  ): Promise<DepartmentSummary> {
    const existing = await this.getDepartment(departmentId);
    if (!existing) {
      throw new DepartmentNotFoundError('Department not found.');
    }
    if (existing.ownerUid !== actorUid) {
      throw new DepartmentForbiddenError('Only the department creator can add faculty members.');
    }

    const currentFaculty = [...(existing.faculty || [])];
    const existingMap = new Map(currentFaculty.map((f) => [f.scholarUserId, f]));
    const nowIso = new Date().toISOString();

    if (!this.mirror.faculty[existing.departmentId]) {
      this.mirror.faculty[existing.departmentId] = {};
    }

    const hasCustomOrder = currentFaculty.some((f) => typeof f.sortOrder === 'number');
    let nextNewSortOrder = currentFaculty.reduce(
      (max, f) => (typeof f.sortOrder === 'number' && f.sortOrder > max ? f.sortOrder : max),
      -1
    ) + 1;

    for (const member of members) {
      const sid = String(member.scholarUserId || '').trim();
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(sid)) {
        throw new DepartmentValidationError('Valid Google Scholar User ID is required.');
      }
      if (!existingMap.has(sid) && existingMap.size >= 500) {
        throw new DepartmentValidationError('Maximum department faculty capacity reached.');
      }

      const prevMember = existingMap.get(sid);
      const assignedSortOrder =
        typeof prevMember?.sortOrder === 'number'
          ? prevMember.sortOrder
          : hasCustomOrder
          ? Math.min(500, nextNewSortOrder++)
          : undefined;
      const facDoc: DepartmentFacultyRecord = {
        scholarUserId: sid,
        departmentId: existing.departmentId,
        ownerUid: existing.ownerUid,
        name: String(member.name || sid).trim().slice(0, 160),
        ...(member.designation?.trim() ? { designation: member.designation.trim().slice(0, 120) } : {}),
        ...(member.affiliation?.trim() ? { affiliation: member.affiliation.trim().slice(0, 220) } : {}),
        ...(member.avatarUrl?.trim() ? { avatarUrl: member.avatarUrl.trim().slice(0, 1500) } : {}),
        ...(member.scholarUrl?.trim() ? { scholarUrl: member.scholarUrl.trim().slice(0, 500) } : {}),
        ...(typeof assignedSortOrder === 'number' ? { sortOrder: assignedSortOrder } : {}),
        addedByUid: prevMember?.addedByUid || actorUid,
        addedAt: prevMember?.addedAt || nowIso,
        updatedAt: nowIso,
      };

      await this.upsertFirestoreDoc(
        `departments/${encodeURIComponent(existing.departmentId)}/faculty/${encodeURIComponent(sid)}`,
        { ...facDoc }
      );
      this.mirror.faculty[existing.departmentId][sid] = facDoc;
      existingMap.set(sid, facDoc);
    }

    const updatedFaculty = Array.from(existingMap.values());
    const { faculty: _oldFac, ...existingDeptFields } = existing;
    const updatedDept: DepartmentSummary = {
      ...existingDeptFields,
      facultyCount: updatedFaculty.length,
      updatedAt: nowIso,
    };
    await this.upsertFirestoreDoc(
      `departments/${encodeURIComponent(existing.departmentId)}`,
      { ...updatedDept }
    );
    this.mirror.departments[existing.departmentId] = updatedDept;
    this.persistMirrorToDisk();
    this.invalidateListCache();

    return { ...updatedDept, faculty: updatedFaculty };
  }

  async removeFacultyMember(
    departmentId: string,
    actorUid: string,
    scholarUserId: string
  ): Promise<DepartmentSummary> {
    const existing = await this.getDepartment(departmentId);
    if (!existing) {
      throw new DepartmentNotFoundError('Department not found.');
    }
    if (existing.ownerUid !== actorUid) {
      throw new DepartmentForbiddenError('Only the department creator can remove faculty members.');
    }

    const sid = scholarUserId.trim();
    await this.deleteFirestoreDoc(
      `departments/${encodeURIComponent(existing.departmentId)}/faculty/${encodeURIComponent(sid)}`
    );
    if (this.mirror.faculty[existing.departmentId]) {
      delete this.mirror.faculty[existing.departmentId][sid];
    }

    const remaining = (existing.faculty || []).filter((f) => f.scholarUserId !== sid);
    const nowIso = new Date().toISOString();
    const updatedDept: DepartmentSummary = {
      ...existing,
      facultyCount: remaining.length,
      updatedAt: nowIso,
    };
    const { faculty: _fac, ...firestoreDeptPayload } = updatedDept;
    await this.upsertFirestoreDoc(
      `departments/${encodeURIComponent(existing.departmentId)}`,
      firestoreDeptPayload
    );
    this.mirror.departments[existing.departmentId] = updatedDept;
    this.persistMirrorToDisk();
    this.invalidateListCache();

    return { ...updatedDept, faculty: remaining };
  }

  async reorderFacultyMembers(
    departmentId: string,
    actorUid: string,
    orderedScholarUserIds: string[]
  ): Promise<DepartmentSummary> {
    const existing = await this.getDepartment(departmentId);
    if (!existing) {
      throw new DepartmentNotFoundError('Department not found.');
    }
    if (existing.ownerUid !== actorUid) {
      throw new DepartmentForbiddenError('Only the department creator can reorder faculty members.');
    }

    const currentFaculty = existing.faculty || [];
    const byId = new Map(currentFaculty.map((f) => [f.scholarUserId, f]));
    const reorderedBase: DepartmentFacultyRecord[] = [];
    const seen = new Set<string>();

    for (const rawId of orderedScholarUserIds || []) {
      const sid = String(rawId || '').trim();
      const record = byId.get(sid);
      if (record && !seen.has(sid)) {
        seen.add(sid);
        reorderedBase.push(record);
      }
    }
    for (const record of currentFaculty) {
      if (!seen.has(record.scholarUserId)) {
        seen.add(record.scholarUserId);
        reorderedBase.push(record);
      }
    }

    const nowIso = new Date().toISOString();
    if (!this.mirror.faculty[existing.departmentId]) {
      this.mirror.faculty[existing.departmentId] = {};
    }

    const changedDocs: DepartmentFacultyRecord[] = [];
    const reorderedFaculty: DepartmentFacultyRecord[] = reorderedBase.map((rec, index) => {
      const boundedOrder = Math.max(0, Math.min(500, index));
      if (rec.sortOrder === boundedOrder) {
        return rec;
      }
      const nextRec: DepartmentFacultyRecord = {
        ...rec,
        sortOrder: boundedOrder,
        updatedAt: nowIso,
      };
      changedDocs.push(nextRec);
      return nextRec;
    });

    await Promise.all(
      changedDocs.map((facDoc) =>
        this.upsertFirestoreDoc(
          `departments/${encodeURIComponent(existing.departmentId)}/faculty/${encodeURIComponent(
            facDoc.scholarUserId
          )}`,
          { ...facDoc }
        )
      )
    );
    for (const facDoc of reorderedFaculty) {
      this.mirror.faculty[existing.departmentId][facDoc.scholarUserId] = facDoc;
    }

    const { faculty: _fac, ...existingDeptFields } = existing;
    const updatedDept: DepartmentSummary = {
      ...existingDeptFields,
      facultyCount: reorderedFaculty.length,
      updatedAt: nowIso,
    };
    await this.upsertFirestoreDoc(
      `departments/${encodeURIComponent(existing.departmentId)}`,
      { ...updatedDept }
    );
    this.mirror.departments[existing.departmentId] = updatedDept;
    this.persistMirrorToDisk();
    this.invalidateListCache();

    return { ...updatedDept, faculty: reorderedFaculty };
  }

  async deleteDepartment(departmentId: string, actorUid: string): Promise<void> {
    const existing = await this.getDepartment(departmentId);
    if (!existing) {
      throw new DepartmentNotFoundError('Department not found.');
    }
    if (existing.ownerUid !== actorUid) {
      throw new DepartmentForbiddenError('Only the department creator can delete this department.');
    }

    for (const f of existing.faculty || []) {
      await this.deleteFirestoreDoc(
        `departments/${encodeURIComponent(existing.departmentId)}/faculty/${encodeURIComponent(
          f.scholarUserId
        )}`
      );
    }
    await this.deleteFirestoreDoc(`departments/${encodeURIComponent(existing.departmentId)}`);
    delete this.mirror.departments[existing.departmentId];
    delete this.mirror.faculty[existing.departmentId];
    this.persistMirrorToDisk();
    this.invalidateListCache();
  }

  async syncFacultySnapshots(
    departmentId: string,
    snapshots: Array<{
      scholarUserId: string;
      name: string;
      affiliation?: string;
      avatarUrl?: string;
      scholarUrl?: string;
    }>
  ): Promise<void> {
    const dept = await this.getDepartment(departmentId);
    if (!dept) return;
    const byId = new Map((dept.faculty || []).map((f) => [f.scholarUserId, f]));
    const nowIso = new Date().toISOString();
    let changed = false;

    for (const snap of snapshots) {
      const existing = byId.get(snap.scholarUserId);
      if (!existing) continue;
      const nextName = snap.name?.trim() || existing.name;
      const nextAff = snap.affiliation?.trim() || existing.affiliation || '';
      const nextAvatar = snap.avatarUrl?.trim() || existing.avatarUrl || '';
      const nextUrl = snap.scholarUrl?.trim() || existing.scholarUrl || '';
      if (
        nextName !== existing.name ||
        nextAff !== (existing.affiliation || '') ||
        nextAvatar !== (existing.avatarUrl || '') ||
        nextUrl !== (existing.scholarUrl || '')
      ) {
        const updated: DepartmentFacultyRecord = {
          ...existing,
          name: nextName.slice(0, 160),
          ...(nextAff ? { affiliation: nextAff.slice(0, 220) } : {}),
          ...(nextAvatar ? { avatarUrl: nextAvatar.slice(0, 1500) } : {}),
          ...(nextUrl ? { scholarUrl: nextUrl.slice(0, 500) } : {}),
          updatedAt: nowIso,
        };
        await this.upsertFirestoreDoc(
          `departments/${encodeURIComponent(departmentId)}/faculty/${encodeURIComponent(
            snap.scholarUserId
          )}`,
          { ...updated }
        );
        if (!this.mirror.faculty[departmentId]) this.mirror.faculty[departmentId] = {};
        this.mirror.faculty[departmentId][snap.scholarUserId] = updated;
        changed = true;
      }
    }
    if (changed) {
      this.persistMirrorToDisk();
      this.invalidateListCache();
    }
  }

  async transferDepartmentOwnership(
    departmentId: string,
    newOwnerUid: string,
    newOwnerName?: string
  ): Promise<DepartmentSummary> {
    const existing = await this.getDepartment(departmentId);
    if (!existing) {
      throw new DepartmentNotFoundError('Department not found.');
    }
    const cleanUid = String(newOwnerUid || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 128);
    if (!cleanUid) {
      throw new DepartmentValidationError('Valid owner UID is required.');
    }

    const cleanName = String(newOwnerName || existing.ownerName || 'Department Coordinator')
      .trim()
      .slice(0, 160);
    if (existing.ownerUid === cleanUid && existing.ownerName === cleanName) {
      return existing;
    }

    const nowIso = new Date().toISOString();
    const existingFaculty = existing.faculty || [];
    const { faculty: _ignoredFaculty, ...existingDeptFields } = existing;
    const nextDept: DepartmentSummary = {
      ...existingDeptFields,
      ownerUid: cleanUid,
      ownerName: cleanName,
      facultyCount: existingFaculty.length,
      updatedAt: nowIso,
    };

    for (const f of existingFaculty) {
      await this.deleteFirestoreDoc(
        `departments/${encodeURIComponent(existing.departmentId)}/faculty/${encodeURIComponent(
          f.scholarUserId
        )}`
      );
    }
    await this.deleteFirestoreDoc(`departments/${encodeURIComponent(existing.departmentId)}`);

    await this.upsertFirestoreDoc(
      `departments/${encodeURIComponent(existing.departmentId)}`,
      { ...nextDept }
    );
    this.mirror.departments[existing.departmentId] = nextDept;
    this.mirror.faculty[existing.departmentId] = {};

    const updatedFaculty: DepartmentFacultyRecord[] = [];
    for (const f of existingFaculty) {
      const nextFac: DepartmentFacultyRecord = {
        ...f,
        departmentId: existing.departmentId,
        ownerUid: cleanUid,
        addedByUid: f.addedByUid || cleanUid,
        updatedAt: nowIso,
      };
      await this.upsertFirestoreDoc(
        `departments/${encodeURIComponent(existing.departmentId)}/faculty/${encodeURIComponent(
          f.scholarUserId
        )}`,
        { ...nextFac }
      );
      this.mirror.faculty[existing.departmentId][f.scholarUserId] = nextFac;
      updatedFaculty.push(nextFac);
    }

    this.persistMirrorToDisk();
    this.invalidateListCache();
    return { ...nextDept, faculty: updatedFaculty };
  }
}

