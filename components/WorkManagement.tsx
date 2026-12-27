'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { AppSelect } from '@/components/AppSelect';
import { 
  Clock, User, CheckCircle2, Pencil, Trash2, Calendar as CalendarIcon, 
  Plus, X, ChevronLeft, ChevronRight, Bell, Home, Tag, Sun, Moon, 
  LayoutGrid, List, Settings, Eye, AlertCircle, PlayCircle, PlusCircle,
  Users, History, FileSpreadsheet, Layers, FileText, ChevronDown, Check, AlertTriangle,
  Camera, MapPin, RefreshCw
} from 'lucide-react';
import CabinSchedule from '@/components/schedule/CabinSchedule';
import { cabinDayOf, callScheduleApi, displayCode, isOffCode, shiftDate, todayKey, type CabinMonth } from '@/lib/workSchedule';
import { supabase } from '@/lib/supabase';
import { removeTaskPhotos, uploadTaskPhotos } from '@/lib/photosApi';
import { DialogCard, TopLayer, isInTopLayer } from '@/components/TopLayer';
import { deleteTasks, deleteWeeklyTasksOfMonth, excludeTaskWorkers, insertTasks, updateTask } from '@/lib/tasksApi';
import * as ExcelJS from 'exceljs';
import QrScanModal from '@/components/QrScanModal';
import VehicleManagementEmployee from '@/components/VehicleManagementEmployee';
import {
  DEFAULT_TASK_TITLES, DEFAULT_CABIN_TITLES, DEFAULT_CARGO_HOLDS, TRASH_KEEP_DAYS,
  EMPTY_TRANSFER_DRAFT, RemarkTransferPicker, TransferIncludeDialog, TransferPendingModal, TaskTrashModal, hasTransferTarget,
  saveRemarkTransfer, fetchPendingTransfers, matchTransfers, formatTransferBlock,
} from '@/components/RemarkTransfer';
import type { TransferDraft, RemarkTransfer } from '@/components/RemarkTransfer';

/** 전달 비고를 받을 수 있는 업무: 오늘 이후의 완료되지 않은 일일업무 */
const canReceiveTransfer = (task: Task) =>
  task.task_type === 'DAILY' && task.status !== 'COMPLETED' &&
  task.start_date >= new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);

export interface Task {
  id: string;
  title: string;
  description?: string;
  start_date: string;
  end_date?: string;
  time_slot?: string;
  assigned_names?: string[];
  day_workers?: string[];
  night_workers?: string[];
  evening_workers?: string[];
  shift_type?: '2교대' | '3교대' | string;
  status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';
  task_type: 'DAILY' | 'DAILY_OTHER' | 'WEEKLY' | 'CABIN';
  created_by_id?: string;
  created_by_name?: string;
  category?: string;      // 호선
  cargo_hold?: string;    // 화물창
  remarks?: string;
  remarks_edited_at?: string | null;
  created_at?: string;
  updated_at?: string;
  completed_by_id?: string;
  completed_by_name?: string;
  completed_at?: string;
  completion_pending_review?: boolean;
  photo_paths?: string[];
  require_all_assignees_consent?: boolean;
  latitude?: number | null;
  longitude?: number | null;
  qr_scanned_at?: string | null;
  qr_scanned_by?: string | null;
  qr_scan_enabled?: boolean;
}

type TaskStatusConsent = {
  task_id: string;
  target_status: Task['status'];
  user_id: string;
  user_name: string;
  created_at?: string;
};

type TaskSafetyConfirmation = {
  id: string;
  task_id: string;
  user_id: string;
  user_name: string;
  confirmation_type: 'START' | 'FINISH';
  checked_items: string[];
  photo_paths: string[];
  created_at: string;
};

export interface CabinVessel {
  id: string;
  name: string;
}

export interface PresetTeam {
  id: string;
  name: string;
  department?: string;
  members: string[];
}

export interface AppUser {
  id?: string;
  name: string;
  department?: string;
  position?: string;
  job_title?: string;
  field?: string;
  phone?: string;
  work_status?: '근무중' | '휴무' | string;
  absence_dates?: string[];
}

const isFormerAppUser = (user?: AppUser | null) => {
  if (!user) return true;
  return [user.department, user.position, user.job_title, user.field].some(value => /퇴사|퇴직|퇴사자|퇴직자/.test(String(value || '')));
};

const C = { navy: '#243B5A', pale: '#F5F6F8', border: '#E2E5E9', text: '#1F2937', muted: '#64748B' };
// ── 업무 등록 칩 목록: 현장에 맞게 자유롭게 수정하세요 (개수 제한 없음) ──
// 관리자가 화면에서 칩을 추가/삭제하면 DB(task_chip_options)에 저장되고, 저장된 목록이 이 기본값을 대신합니다.
// 기본 칩 목록(DEFAULT_TASK_TITLES 등)은 '@/components/RemarkTransfer'에서 가져옵니다. (직원 화면과 공유)

const inputClass = 'w-full rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-3 py-2 text-xs text-[#1F2937] outline-none focus:border-[#243B5A] focus:bg-white transition-colors';

const compressDailyWorkPhoto = async (file: File): Promise<File> => {
  if (!file.type.startsWith('image/')) throw new Error('이미지 파일만 등록할 수 있습니다.');
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = objectUrl;
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('이미지를 읽을 수 없습니다.'));
    });

    const maxSide = 1600;
    const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('사진 압축을 시작할 수 없습니다.');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    let quality = 0.82;
    let blob: Blob | null = null;
    for (let attempt = 0; attempt < 7; attempt += 1) {
      blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= 500 * 1024) break;
      quality = Math.max(0.45, quality - 0.07);
    }
    if (!blob) throw new Error('사진 압축에 실패했습니다.');
    if (blob.size > 500 * 1024) throw new Error('사진 용량을 500KB 이하로 줄이지 못했습니다. 다른 사진을 선택해 주세요.');
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'daily-photo';
    return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
};

// JPEG 사진을 ZIP(Store 방식)으로 묶어 다운로드합니다. 별도 라이브러리 설치가 필요 없습니다.
const downloadFilesAsZip = async (files: { url: string; name: string }[], zipFileName: string) => {
  if (!files.length) throw new Error('압축할 사진이 없습니다.');
  const encoder = new TextEncoder();
  const crc32 = (bytes: Uint8Array) => {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) {
      crc ^= bytes[i];
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const write16 = (view: DataView, offset: number, value: number) => view.setUint16(offset, value, true);
  const write32 = (view: DataView, offset: number, value: number) => view.setUint32(offset, value >>> 0, true);
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let localOffset = 0;

  for (const file of files) {
    const response = await fetch(file.url);
    if (!response.ok) throw new Error(`사진 다운로드 실패: ${file.name}`);
    const data = new Uint8Array(await response.arrayBuffer());
    const nameBytes = encoder.encode(file.name);
    const crc = crc32(data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(localHeader.buffer);
    write32(localView, 0, 0x04034b50);
    write16(localView, 4, 20);
    write16(localView, 6, 0x0800);
    write16(localView, 8, 0);
    write16(localView, 10, 0);
    write16(localView, 12, 0);
    write32(localView, 14, crc);
    write32(localView, 18, data.length);
    write32(localView, 22, data.length);
    write16(localView, 26, nameBytes.length);
    write16(localView, 28, 0);
    localHeader.set(nameBytes, 30);
    localParts.push(localHeader, data);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(centralHeader.buffer);
    write32(centralView, 0, 0x02014b50);
    write16(centralView, 4, 20);
    write16(centralView, 6, 20);
    write16(centralView, 8, 0x0800);
    write16(centralView, 10, 0);
    write16(centralView, 12, 0);
    write16(centralView, 14, 0);
    write32(centralView, 16, crc);
    write32(centralView, 20, data.length);
    write32(centralView, 24, data.length);
    write16(centralView, 28, nameBytes.length);
    write16(centralView, 30, 0);
    write16(centralView, 32, 0);
    write16(centralView, 34, 0);
    write16(centralView, 36, 0);
    write32(centralView, 38, 0);
    write32(centralView, 42, localOffset);
    centralHeader.set(nameBytes, 46);
    centralParts.push(centralHeader);
    localOffset += localHeader.length + data.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  write32(endView, 0, 0x06054b50);
  write16(endView, 4, 0);
  write16(endView, 6, 0);
  write16(endView, 8, files.length);
  write16(endView, 10, files.length);
  write32(endView, 12, centralSize);
  write32(endView, 16, localOffset);
  write16(endView, 20, 0);

  const zipParts = [...localParts, ...centralParts, end].map(part =>
    part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength) as ArrayBuffer
  );
  const blob = new Blob(zipParts, { type: 'application/zip' });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = zipFileName.endsWith('.zip') ? zipFileName : `${zipFileName}.zip`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
};


// 업무 조회 범위: 기본은 오늘 기준 최근 N일 + 앞으로의 업무 + 확인 대기 업무. 더 오래된 이력은 '더 불러오기'로 필요할 때만 조회합니다.
const TASK_WINDOW_DAYS = 14;
// 화면 복귀 시 인원/휴무 정보를 다시 조회하는 최소 간격
const APP_USERS_REFRESH_MS = 5 * 60 * 1000;

// 거의 바뀌지 않는 CABIN 호선·팀 목록은 기기에 1시간 보관합니다.
// 이 기기에서 추가/수정/삭제하면 바로 다시 조회합니다.
const LIST_CACHE_MS = 60 * 60 * 1000;
const readListCache = (key: string): any[] | null => {
  try {
    const cached = JSON.parse(localStorage.getItem(key) || 'null');
    const age = Date.now() - Number(cached?.at);
    return Array.isArray(cached?.rows) && age >= 0 && age < LIST_CACHE_MS ? cached.rows : null;
  } catch {
    return null;
  }
};
const writeListCache = (key: string, rows: any[]) => {
  try {
    localStorage.setItem(key, JSON.stringify({ at: Date.now(), rows }));
  } catch {
    // 저장소를 쓸 수 없으면 기존처럼 매번 조회합니다.
  }
};
const TASK_SELECT = 'id, title, description, start_date, end_date, time_slot, assigned_names, day_workers, night_workers, evening_workers, shift_type, status, task_type, created_by_id, created_by_name, category, cargo_hold, remarks, remarks_edited_at, created_at, updated_at, completed_by_id, completed_by_name, completed_at, completion_pending_review, photo_paths, require_all_assignees_consent, qr_scan_enabled, latitude, longitude, qr_scanned_at, qr_scanned_by';

// 업무 등록·변경·삭제 시 담당자에게 푸시 알림 (실패해도 화면 동작에는 영향 없음)
const notifyTaskPush = (body: Record<string, unknown>) => {
  void fetch('/api/push/notify', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => {});
};

const taskAssigneeNames = (task: Partial<Task> | null | undefined): string[] => {
  if (!task) return [];
  const list = task.task_type === 'CABIN'
    ? [...(task.day_workers || []), ...(task.evening_workers || []), ...(task.night_workers || [])]
    : [...(task.assigned_names || [])];
  return list.map((n) => String(n || '').trim()).filter(Boolean);
};

const addDaysToDateString = (base: string, days: number) => {
  const d = new Date(`${base}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const toNameList = (value: any): string[] => (Array.isArray(value) ? value : (value ? String(value).split(',').map((s: string) => s.trim()) : []));

const normalizeTaskRow = (t: any): Task => ({
  ...t,
  status: t.status || 'PENDING',
  completion_pending_review: t.completion_pending_review === true,
  require_all_assignees_consent: t.require_all_assignees_consent === true,
  qr_scan_enabled: t.qr_scan_enabled === true,
  assigned_names: toNameList(t.assigned_names),
  day_workers: toNameList(t.day_workers),
  night_workers: toNameList(t.night_workers),
  evening_workers: toNameList(t.evening_workers),
  shift_type: t.shift_type || '2교대',
});
// 안전 확인 내역 조회: 업무 ID 수백 개를 URL(in.(...))에 넣으면 요청·로그가 매우 커지므로,
// "대상 업무 중 가장 오래된 생성 시각 이후" 기록만 받아온 뒤 화면에서 업무 ID로 거릅니다.
// (안전 확인 기록은 항상 업무 생성 이후에 만들어지므로 누락이 없습니다.)
const SAFETY_SELECT = 'id, task_id, user_id, user_name, confirmation_type, checked_items, photo_paths, created_at';
const fetchSafetyConfirmationsForTasks = async (targetTasks: Task[]): Promise<TaskSafetyConfirmation[]> => {
  const safetyTasks = targetTasks.filter(task => task.task_type === 'DAILY' || task.task_type === 'DAILY_OTHER');
  if (safetyTasks.length === 0) return [];
  const idSet = new Set(safetyTasks.map(task => task.id));
  const createdTimes = safetyTasks.map(task => task.created_at).filter((value): value is string => Boolean(value));
  let query = supabase.from('task_safety_confirmations').select(SAFETY_SELECT);
  if (createdTimes.length === safetyTasks.length) {
    const earliest = createdTimes.reduce((min, value) => (value < min ? value : min));
    query = query.gte('created_at', earliest);
  } else {
    // 생성 시각이 없는 업무가 섞여 있으면 기존 방식(ID 목록)으로 조회합니다.
    query = query.in('task_id', Array.from(idSet));
  }
  const { data, error } = await query;
  if (error) throw error;
  return ((data || []) as TaskSafetyConfirmation[]).filter(row => idSet.has(row.task_id)).map(row => ({
    ...row,
    checked_items: Array.isArray(row.checked_items) ? row.checked_items : [],
    photo_paths: Array.isArray(row.photo_paths) ? row.photo_paths : [],
  }));
};


const formatDateToYYYYMMDD = (d: Date) => {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const formatToShortDate = (dateStr?: string) => {
  if (!dateStr) return '';
  const parts = dateStr.split(/[-/]/);
  if (parts.length === 3) {
    const yy = parts[0].slice(-2);
    return `${yy}/${parts[1]}/${parts[2]}`;
  }
  return dateStr;
};

const formatShortTimeSlot = (slot?: string) => {
  if (!slot) return '';
  if (slot.includes('오전')) return '오전';
  if (slot.includes('오후')) return '오후';
  if (slot.includes('종일')) return '종일';
  if (slot.includes('야간')) return '야간';
  return slot;
};

const getMonday = (d: Date) => {
  const date = new Date(d);
  const day = date.getDay();
  const diff = date.getDate() - day + (day === 0 ? -6 : 1);
  return new Date(date.setDate(diff));
};

function isFormerEmployee(user: AppUser): boolean {
  const values = [user.department, user.position, user.job_title, user.field]
    .map(value => String(value || '').trim().toLowerCase());
  return values.some(value => /퇴사|퇴직|퇴사자|퇴직자/.test(value));
}

function isMarkedOff(user: AppUser | undefined, date: string): boolean {
  if (!user || !date) return false;
  // 날짜별 user_day_status 기록만 기준으로 판정합니다.
  // app_users.work_status는 이전 날짜의 값이 남을 수 있으므로 휴무 판정에 사용하지 않습니다.
  return Array.isArray(user.absence_dates) && user.absence_dates.includes(date);
}

function isOperationsOrManagement(user: AppUser): boolean {
  const department = String(user.department || '').replace(/\s/g, '').toLowerCase();
  return department.includes('운영') || department.includes('관리');
}

/** 탭해서 고르는 칩 선택기. 직접 입력도 가능 (타이핑 최소화용). editable 이면 칩 추가/삭제 가능 */
function ChipPicker({
  options,
  value,
  onChange,
  placeholder,
  required = false,
  alwaysShowInput = false,
  allowClear = true,
  editable = false,
  onAddOption,
  onRemoveOption,
}: {
  options: string[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
  alwaysShowInput?: boolean;
  allowClear?: boolean;
  editable?: boolean;
  onAddOption?: (label: string) => void | Promise<void>;
  onRemoveOption?: (label: string) => void | Promise<void>;
}) {
  const [typing, setTyping] = useState(false);
  const [editing, setEditing] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const isCustomValue = value.trim() !== '' && !options.includes(value);
  const showInput = alwaysShowInput || typing || isCustomValue;

  const submitNew = async () => {
    const label = newLabel.trim();
    if (!label || !onAddOption) return;
    await onAddOption(label);
    setNewLabel('');
  };

  return (
    <div className="space-y-1.5">
      {editable && (
        <div className="flex justify-end">
          <button type="button" onClick={() => setEditing(v => !v)} className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${editing ? 'bg-[#243B5A] text-white' : 'text-[#2563EB] hover:underline'}`}>
            {editing ? '편집 완료' : '칩 편집'}
          </button>
        </div>
      )}
      <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
        {options.map(option => {
          if (editing) {
            return (
              <span key={option} className="inline-flex items-center gap-1 rounded-full border border-[#E2E5E9] bg-white py-1 pl-3 pr-1.5 text-xs font-semibold text-[#475569]">
                {option}
                <button type="button" aria-label={`${option} 삭제`} onClick={() => void onRemoveOption?.(option)} className="flex h-5 w-5 items-center justify-center rounded-full text-red-600 hover:bg-red-50"><X className="h-3 w-3" /></button>
              </span>
            );
          }
          const selected = value === option;
          return (
            <button
              key={option}
              type="button"
              onClick={() => { setTyping(false); onChange(selected && allowClear ? '' : option); }}
              className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${selected ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#E2E5E9] bg-white text-[#475569] active:bg-[#F5F6F8]'}`}
            >
              {option}
            </button>
          );
        })}
        {options.length === 0 && !editing && <span className="px-1 text-[11px] text-[#94A3B8]">등록된 칩이 없습니다.</span>}
        {!alwaysShowInput && !editing && (
          <button
            type="button"
            onClick={() => { if (showInput) { setTyping(false); if (isCustomValue) onChange(''); } else { setTyping(true); onChange(''); } }}
            className={`rounded-full border border-dashed px-3 py-1.5 text-xs font-semibold ${showInput ? 'border-[#243B5A] bg-[#F1F5F9] text-[#243B5A]' : 'border-[#CBD5E1] bg-white text-[#64748B]'}`}
          >
            {showInput ? '직접 입력 닫기' : '+ 직접 입력'}
          </button>
        )}
      </div>
      {editing ? (
        <div className="flex gap-1.5">
          <input
            type="text"
            value={newLabel}
            onChange={(event) => setNewLabel(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void submitNew(); } }}
            placeholder="추가할 칩 이름"
            className={inputClass}
          />
          <button type="button" onClick={() => void submitNew()} className="shrink-0 rounded-lg bg-[#243B5A] px-3 text-xs font-semibold text-white">추가</button>
        </div>
      ) : showInput ? (
        <input
          type="text"
          required={required}
          autoFocus={typing}
          placeholder={placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className={inputClass}
        />
      ) : null}
    </div>
  );
}

/** 달력 모달 안에서 사용하는 앱 공통 스타일의 연도·월 선택 메뉴 */
function CalendarPickerSelect({
  value,
  options,
  onChange,
  ariaLabel,
  className = '',
}: {
  value: number;
  options: Array<{ value: number; label: string }>;
  onChange: (value: number) => void;
  ariaLabel: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const selected = options.find(option => option.value === value);

  return (
    <div className={`relative min-w-0 ${className}`}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(current => !current)}
        className="flex h-8 w-full min-w-0 items-center justify-between gap-1 rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-2 text-xs font-bold text-[#243B5A] outline-none transition-colors hover:border-[#243B5A] hover:bg-white"
      >
        <span className="truncate">{selected?.label || value}</span>
        <ChevronDown className="h-3 w-3 shrink-0 text-[#64748B]" />
      </button>
      {open && (
        <div role="listbox" aria-label={ariaLabel} className="absolute left-0 top-[calc(100%+4px)] z-[40] max-h-48 w-full min-w-[76px] overflow-y-auto rounded-lg border border-[#E2E5E9] bg-white p-1 shadow-[0_8px_20px_rgba(15,23,42,0.16)]">
          {options.map(option => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={option.value === value}
              onClick={() => { onChange(option.value); setOpen(false); }}
              className={`mb-0.5 flex w-full items-center justify-center rounded-md px-2 py-2 text-xs last:mb-0 ${option.value === value ? 'bg-[#243B5A] font-bold text-white' : 'text-[#1F2937] hover:bg-[#F5F6F8]'}`}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** cert.tsx 스타일을 참조한 앱 공통 달력 날짜 선택 컴포넌트 */
function CalendarDatePicker({
  value,
  onChange,
  className = inputClass,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  className?: string;
  label?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const initialDate = value && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10)))
    : new Date();
  const [viewYear, setViewYear] = useState(initialDate.getFullYear());
  const [viewMonth, setViewMonth] = useState(initialDate.getMonth());
  const [inputText, setInputText] = useState(value || '');
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setInputText(value || '');
  }, [value]);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (event: MouseEvent | TouchEvent) => {
      if (isInTopLayer(event.target)) return; // 알림·선택 메뉴(맨 앞 레이어) 안의 클릭은 바깥으로 보지 않음
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setIsOpen(false);
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isOpen]);

  const moveMonth = (amount: number) => {
    const next = new Date(viewYear, viewMonth + amount, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const firstDay = new Date(viewYear, viewMonth, 1).getDay();
  const selected = value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
  const today = formatDateToYYYYMMDD(new Date());

  const commitTypedDate = () => {
    const trimmed = inputText.trim();
    if (!trimmed) {
      onChange('');
      setInputText('');
      return;
    }
    const normalizedInput = /^\d{8}$/.test(trimmed)
      ? `${trimmed.slice(0, 4)}-${trimmed.slice(4, 6)}-${trimmed.slice(6, 8)}`
      : trimmed;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalizedInput);
    if (match) {
      const year = Number(match[1]);
      const month = Number(match[2]);
      const day = Number(match[3]);
      const candidate = new Date(year, month - 1, day);
      if (candidate.getFullYear() === year && candidate.getMonth() === month - 1 && candidate.getDate() === day) {
        const normalized = `${match[1]}-${match[2]}-${match[3]}`;
        onChange(normalized);
        setInputText(normalized);
        return;
      }
    }
    setInputText(value || '');
  };

  const chooseDate = (day: number) => {
    const nextValue = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    onChange(nextValue);
    setInputText(nextValue);
    setIsOpen(false);
  };

  return (
    <div ref={rootRef} className="relative w-full min-w-0 space-y-1">
      {label && <label className="block text-[11px] font-semibold text-[#1F2937]">{label}</label>}
      <div className="flex min-w-0 items-center gap-1">
        <input
          type="text"
          inputMode="numeric"
          value={inputText}
          onChange={(event) => setInputText(event.target.value)}
          onBlur={commitTypedDate}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); commitTypedDate(); } }}
          placeholder="YYYY-MM-DD 직접 입력"
          aria-label={label ? `${label} 날짜 직접 입력 (YYYY-MM-DD)` : "날짜 직접 입력 (YYYY-MM-DD)"}
          className={`${className} min-w-0 flex-1`}
        />
        <button
          type="button"
          onClick={() => {
            if (!isOpen) {
              const current = selected ? new Date(Number(selected.slice(0, 4)), Number(selected.slice(5, 7)) - 1, Number(selected.slice(8, 10))) : new Date();
              setViewYear(current.getFullYear());
              setViewMonth(current.getMonth());
            }
            setIsOpen(open => !open);
          }}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#E2E5E9] bg-white text-[#243B5A] hover:bg-[#F5F6F8] transition-colors"
          aria-label="달력 열기"
          aria-haspopup="dialog"
          aria-expanded={isOpen}
        >
          <CalendarIcon className="h-4 w-4" />
        </button>
      </div>
      {isOpen && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/25 p-4"
          onClick={() => setIsOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="날짜 선택"
            onClick={(event) => event.stopPropagation()}
            className="relative w-[min(320px,calc(100vw-32px))] max-h-[calc(100dvh-32px)] overflow-y-auto rounded-2xl border border-[#E2E5E9] bg-white p-3 shadow-[0_12px_32px_rgba(15,23,42,0.18)] text-[#1F2937]"
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <button type="button" onClick={() => moveMonth(-1)} aria-label="이전 달" className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E2E5E9] bg-[#F8FAFC] text-[#243B5A] hover:bg-[#EEF2F7]"><ChevronLeft className="h-4 w-4" /></button>
              <div className="flex min-w-0 items-center gap-1">
                <CalendarPickerSelect
                  ariaLabel="연도 선택"
                  value={viewYear}
                  onChange={setViewYear}
                  className="w-[104px]"
                  options={Array.from({ length: Math.max(80, new Date().getFullYear() - 1960 + 21) }, (_, index) => 1960 + index).map(year => ({ value: year, label: `${year}년` }))}
                />
                <CalendarPickerSelect
                  ariaLabel="월 선택"
                  value={viewMonth}
                  onChange={setViewMonth}
                  className="w-[66px]"
                  options={Array.from({ length: 12 }, (_, month) => ({ value: month, label: `${month + 1}월` }))}
                />
              </div>
              <button type="button" onClick={() => moveMonth(1)} aria-label="다음 달" className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E2E5E9] bg-[#F8FAFC] text-[#243B5A] hover:bg-[#EEF2F7]"><ChevronRight className="h-4 w-4" /></button>
            </div>
            <div className="grid grid-cols-7 gap-1 text-center">
              {['일', '월', '화', '수', '목', '금', '토'].map((day, index) => <div key={day} className={`py-1 text-[11px] font-semibold ${index === 0 ? 'text-[#DC2626]' : index === 6 ? 'text-[#2563EB]' : 'text-[#64748B]'}`}>{day}</div>)}
              {Array.from({ length: firstDay }, (_, index) => <div key={`empty-${index}`} />)}
              {Array.from({ length: daysInMonth }, (_, index) => {
                const day = index + 1;
                const dateKey = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                const isSelected = dateKey === selected;
                const isToday = dateKey === today;
                const weekday = new Date(viewYear, viewMonth, day).getDay();
                return <button key={dateKey} type="button" onClick={() => chooseDate(day)} aria-pressed={isSelected} className={`h-9 rounded-lg text-xs transition-colors ${isSelected ? 'bg-[#243B5A] font-bold text-white shadow-sm' : isToday ? 'border border-[#243B5A] font-bold text-[#243B5A]' : `hover:bg-[#EEF2F7] ${weekday === 0 ? 'text-[#DC2626]' : weekday === 6 ? 'text-[#2563EB]' : 'text-[#1F2937]'}`}`}>{day}</button>;
              })}
            </div>
            <div className="mt-3 flex items-center justify-between border-t border-[#E2E5E9] pt-2">
              <button type="button" onClick={() => { const now = new Date(); const date = formatDateToYYYYMMDD(now); setViewYear(now.getFullYear()); setViewMonth(now.getMonth()); onChange(date); setInputText(date); setIsOpen(false); }} className="rounded-lg px-3 py-2 text-xs font-semibold text-[#243B5A] hover:bg-[#F5F6F8]">오늘</button>
              <div className="flex items-center gap-1">
                {selected && <button type="button" onClick={() => { onChange(''); setInputText(''); setIsOpen(false); }} className="rounded-lg px-3 py-2 text-xs font-semibold text-[#64748B] hover:bg-[#F5F6F8]">지우기</button>}
                <button type="button" onClick={() => setIsOpen(false)} className="rounded-lg bg-[#243B5A] px-3 py-2 text-xs font-semibold text-white hover:bg-[#1B2F49]">닫기</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** 앱 공통 달력과 동일한 팝업 스타일의 월 전용 선택기 */
function MonthOnlyPicker({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const parsed = /^\d{4}-\d{2}$/.test(value) ? value.split('-').map(Number) : [new Date().getFullYear(), new Date().getMonth() + 1];
  const [year, setYear] = useState(parsed[0]);
  const [month, setMonth] = useState(parsed[1]);
  useEffect(() => {
    if (/^\d{4}-\d{2}$/.test(value)) {
      const [y, m] = value.split('-').map(Number);
      setYear(y); setMonth(m);
    }
  }, [value]);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [open]);
  return <>
    <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-expanded={open} className="flex items-center gap-1 rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-2 py-1.5 text-[11px] font-semibold whitespace-nowrap text-[#243B5A] hover:border-[#243B5A]">
      <CalendarIcon className="h-3 w-3 shrink-0" />{value.replace('-', '년 ')}월
    </button>
    {open && <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/25 p-4" onClick={() => setOpen(false)}>
      <div role="dialog" aria-modal="true" aria-label="월 선택" onClick={event => event.stopPropagation()} className="w-[min(320px,calc(100vw-32px))] rounded-2xl border border-[#E2E5E9] bg-white p-3 text-[#1F2937] shadow-[0_12px_32px_rgba(15,23,42,0.18)]">
        <div className="mb-3 flex items-center justify-between border-b border-[#E2E5E9] pb-2">
          <span className="text-sm font-bold text-[#243B5A]">월 선택</span>
          <button type="button" onClick={() => setOpen(false)} aria-label="월 선택 닫기" className="rounded-lg p-1.5 text-[#64748B] hover:bg-[#F5F6F8]"><X className="h-4 w-4" /></button>
        </div>
        <div className="flex items-center gap-2">
          <CalendarPickerSelect
            ariaLabel="연도 선택"
            value={year}
            onChange={setYear}
            className="flex-1"
            options={Array.from({ length: 81 }, (_, i) => new Date().getFullYear() - 60 + i).map(y => ({ value: y, label: `${y}년` }))}
          />
          <CalendarPickerSelect
            ariaLabel="월 선택"
            value={month}
            onChange={setMonth}
            className="flex-1"
            options={Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: `${i + 1}월` }))}
          />
        </div>
        <div className="mt-3 flex justify-between border-t border-[#E2E5E9] pt-2">
          <button type="button" onClick={() => { const now = new Date(); setYear(now.getFullYear()); setMonth(now.getMonth() + 1); }} className="rounded-lg px-3 py-2 text-xs font-semibold text-[#243B5A] hover:bg-[#F5F6F8]">이번 달</button>
          <button type="button" onClick={() => { onChange(`${year}-${String(month).padStart(2, '0')}`); setOpen(false); }} className="rounded-lg bg-[#243B5A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1B2F49]">선택</button>
        </div>
      </div>
    </div>}
  </>;
}

type CompactTimeOption = { value: string; label: string };

/** 앱 입력창 스타일을 유지하는 작은 시간 선택 메뉴 */
function CompactTimeSelect({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: string;
  options: CompactTimeOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const selected = options.find(option => option.value === value);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: MouseEvent | TouchEvent) => {
      if (isInTopLayer(event.target)) return; // 알림·선택 메뉴(맨 앞 레이어) 안의 클릭은 바깥으로 보지 않음
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const closeEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', closeOutside);
    document.addEventListener('touchstart', closeOutside);
    document.addEventListener('keydown', closeEscape);
    return () => {
      document.removeEventListener('mousedown', closeOutside);
      document.removeEventListener('touchstart', closeOutside);
      document.removeEventListener('keydown', closeEscape);
    };
  }, [open]);

  return <div ref={rootRef} className="relative min-w-0">
    <button
      type="button"
      aria-label={ariaLabel}
      aria-haspopup="listbox"
      aria-expanded={open}
      onClick={() => setOpen(current => !current)}
      className="flex h-9 w-full min-w-0 items-center justify-between gap-1 rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-2.5 text-xs font-semibold tabular-nums text-[#1F2937] outline-none transition-colors hover:border-[#243B5A] focus:border-[#243B5A] focus:bg-white"
    >
      <span className="truncate">{selected?.label || value}</span>
      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
    </button>
    {open && <div role="listbox" aria-label={ariaLabel} className="absolute left-0 top-[calc(100%+4px)] z-[80] max-h-48 w-full min-w-[76px] overflow-y-auto rounded-lg border border-[#E2E5E9] bg-white p-1 shadow-[0_8px_20px_rgba(15,23,42,0.16)]">
      {options.map(option => <button
        key={option.value}
        type="button"
        role="option"
        aria-selected={option.value === value}
        onClick={() => { onChange(option.value); setOpen(false); }}
        className={`mb-0.5 flex w-full items-center justify-center rounded-md px-2 py-2 text-xs tabular-nums last:mb-0 ${option.value === value ? 'bg-[#243B5A] font-bold text-white' : 'text-[#1F2937] hover:bg-[#F5F6F8]'}`}
      >{option.label}</button>)}
    </div>}
  </div>;
}

type StyledSelectOption = { value: string; label: string };

/** cert.tsx 스타일을 참조한 앱 공통 드롭메뉴 (셀렉트 박스) 컴포넌트 */
function AppStyledSelect({
  value,
  options,
  onChange,
  className = inputClass,
  placeholder = '선택해주세요',
  disabled = false,
  ariaLabel = '항목 선택',
}: {
  value: string;
  options: StyledSelectOption[];
  onChange: (value: string) => void;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [open]);
  const selected = options.find(option => option.value === value);
  return <>
    <button
      type="button"
      className={`${className} flex items-center justify-between gap-2 text-left ${disabled ? 'cursor-not-allowed opacity-60' : 'hover:border-[#243B5A]'}`}
      onClick={() => { if (!disabled) setOpen(true); }}
      aria-label={ariaLabel}
      aria-haspopup="dialog"
      aria-expanded={open}
      disabled={disabled}
    >
      <span className={`min-w-0 flex-1 truncate ${selected ? 'text-[#1F2937]' : 'text-[#94A3B8]'}`}>{selected?.label || placeholder}</span>
      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
    </button>
    {open && <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/25 p-4" onClick={() => setOpen(false)}>
      <div role="dialog" aria-modal="true" aria-label={ariaLabel} onClick={event => event.stopPropagation()} className="w-full max-w-sm overflow-hidden rounded-2xl border border-[#E2E5E9] bg-white shadow-[0_12px_32px_rgba(15,23,42,0.18)]">
        <div className="flex items-center justify-between gap-3 border-b border-[#E2E5E9] bg-[#F8FAFC] px-4 py-3">
          <span className="text-sm font-bold text-[#243B5A]">{ariaLabel}</span>
          <button type="button" onClick={() => setOpen(false)} className="rounded-lg p-1.5 text-[#64748B] hover:bg-[#E2E8F0]" aria-label="선택 메뉴 닫기"><X className="h-4 w-4" /></button>
        </div>
        <div className="max-h-[60dvh] overflow-y-auto p-2">
          {options.map(option => <button key={option.value} type="button" onClick={() => { onChange(option.value); setOpen(false); }} className={`mb-1 flex w-full items-center justify-between gap-3 rounded-lg px-3 py-3 text-left text-sm transition-colors last:mb-0 ${option.value === value ? 'bg-[#243B5A] font-bold text-white' : 'text-[#1F2937] hover:bg-[#F5F6F8]'}`}>
            <span className="min-w-0 break-words">{option.label}</span>
            {option.value === value && <span aria-hidden="true" className="shrink-0">✓</span>}
          </button>)}
          {options.length === 0 && <p className="px-3 py-4 text-center text-xs text-[#64748B]">선택 가능한 항목이 없습니다.</p>}
        </div>
      </div>
    </div>}
  </>;
}
/** 하단 메뉴의 '차량'에서 바로 여는 관리자 차량 화면 */
export function AdminVehicleManagement({ currentUser }: { currentUser?: { id: string; name: string; role: string } | null }) {
  return (
    <div className="p-0">
      <VehicleManagementEmployee currentUser={currentUser ? { id: currentUser.id, name: currentUser.name, role: currentUser.role } : null} isAdmin />
    </div>
  );
}

export default function WorkManagement({ currentUser }: { currentUser?: { id: string; name: string; role: string } | null }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [vessels, setVessels] = useState<CabinVessel[]>([]);
  const [presetTeams, setPresetTeams] = useState<PresetTeam[]>([]);
  const [selectedPresetTeamId, setSelectedPresetTeamId] = useState('');
  const [appUsers, setAppUsers] = useState<AppUser[]>([]);
  const [absenceStatusLoaded, setAbsenceStatusLoaded] = useState(false);
  const absenceReconcileInFlightRef = useRef(false);
  const [departments, setDepartments] = useState<string[]>([]);
  const [validUserNames, setValidUserNames] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const isAdmin = useMemo(() => {
    const role = String(currentUser?.role || '').trim().toUpperCase();
    return ['SUPER_ADMIN', 'WORK_ADMIN', 'ADMIN'].includes(role) || currentUser?.role === '관리자';
  }, [currentUser]);
  const currentUserId = currentUser?.id;
  const currentUserNameForFetch = currentUser?.name;

  const canManageTask = useCallback((task: Task) => {
    if (isAdmin) return true;
    if (task.task_type !== 'DAILY_OTHER' || !currentUser) return false;
    if (task.created_by_id && currentUser.id) return task.created_by_id === currentUser.id;
    return Boolean(task.created_by_name && currentUser.name && task.created_by_name.trim().toLowerCase() === currentUser.name.trim().toLowerCase());
  }, [isAdmin, currentUser]);

  const getTaskParticipants = useCallback((task: Task) => {
    const names = Array.from(new Set([
      ...(task.assigned_names || []),
      ...(task.day_workers || []),
      ...(task.evening_workers || []),
      ...(task.night_workers || []),
    ].map(name => String(name || '').trim()).filter(Boolean)));
    return names.map(name => {
      const normalizedName = name.toLowerCase();
      const user = appUsers.find(item => String(item.name || '').trim().toLowerCase() === normalizedName);
      return {
        name,
        userId: user?.id ? String(user.id) : `name:${normalizedName}`,
      };
    });
  }, [appUsers]);

  const [taskTab, setTaskTab] = useState<'DAILY' | 'WEEKLY' | 'CABIN' | 'VEHICLE'>('DAILY');
  const [dailySubTab, setDailySubTab] = useState<'ACTIVE' | 'OTHER' | 'HISTORY' | 'MINE'>('ACTIVE'); 
  const [cabinSubTab, setCabinSubTab] = useState<string>('ALL');
  // 근무표의 CABIN 편성: 달마다 한 번만 받아 둡니다. (10분이 지나면 다시 조회)
  const [cabinDate, setCabinDate] = useState(() => todayKey());
  const [cabinMonths, setCabinMonths] = useState<Record<string, CabinMonth>>({});
  const [cabinLoading, setCabinLoading] = useState(false);
  const [cabinError, setCabinError] = useState('');
  const cabinFetchedRef = useRef<Record<string, number>>({});
  const loadCabinMonth = useCallback(async (month: string, force = false) => {
    if (!isAdmin || (!force && Date.now() - (cabinFetchedRef.current[month] || 0) < 10 * 60 * 1000)) return;
    cabinFetchedRef.current[month] = Date.now();
    setCabinLoading(true);
    setCabinError('');
    try {
      const data = await callScheduleApi<CabinMonth>('cabin', { month });
      setCabinMonths((prev) => ({ ...prev, [month]: data }));
    } catch (error) {
      cabinFetchedRef.current[month] = 0;
      setCabinError(error instanceof Error ? error.message : '근무표를 불러오지 못했습니다.');
    } finally {
      setCabinLoading(false);
    }
  }, [isAdmin]);
  const cabinMonthKey = cabinDate.slice(0, 7);
  useEffect(() => { void loadCabinMonth(cabinMonthKey); }, [cabinMonthKey, loadCabinMonth]);
  // 그날 근무표에 있는 호선은 직접 등록한 CABIN 업무보다 근무표를 우선합니다.
  const coveredByRoster = useCallback((task: Task, date: string) => {
    if (task.task_type !== 'CABIN' || task.start_date > date || (task.end_date || task.start_date) < date) return false;
    const ship = /\d{4}/.exec(task.category || '')?.[0];
    return !!ship && cabinDayOf(cabinMonths[date.slice(0, 7)], date).some((item) => item.ship === ship);
  }, [cabinMonths]);
  // 그날의 휴무 구분: 근무표(휴무·연차·대휴·반차)를 먼저 보고, 없으면 인사관리의 날짜별 휴무를 봅니다.
  const restCodeOf = useCallback((user: AppUser | undefined, date: string): string => {
    if (!user || !date) return '';
    const code = cabinMonths[date.slice(0, 7)]?.rest?.[String(user.id || '')]?.[String(Number(date.slice(8, 10)))];
    if (code === '근무') return '';
    return code && isOffCode(code) ? displayCode(code) : isMarkedOff(user, date) ? '휴무' : code || '';
  }, [cabinMonths]);
  const isUserOffOnDate = useCallback((user: AppUser | undefined, date: string) => isOffCode(restCodeOf(user, date)), [restCodeOf]);
  const restCodeByName = (name: string, date: string) => restCodeOf(appUsers.find(user => user.name?.trim().toLowerCase() === name.trim().toLowerCase()), date);
  const [cabinStatusSubTab, setCabinStatusSubTab] = useState<'ACTIVE' | 'HISTORY'>('ACTIVE');
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([]);

  const [tableFilterVessel, setTableFilterVessel] = useState<string>('ALL');
  const [tableFilterCargoHold, setTableFilterCargoHold] = useState<string>('ALL');
  const [tableFilterDate, setTableFilterDate] = useState<string>('ALL');
  const [tableFilterTimeSlot, setTableFilterTimeSlot] = useState<string>('ALL');
  const [tableFilterStatus, setTableFilterStatus] = useState<string>('ALL');

  const [activeFilterDropdown, setActiveFilterDropdown] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');

  const [weeklyViewMode, setWeeklyViewMode] = useState<'GRID' | 'LIST'>('GRID');
  const [currentWeekMonday, setCurrentWeekMonday] = useState<Date>(() => getMonday(new Date()));
  const [isWeekJumpOpen, setIsWeekJumpOpen] = useState(false);
  const weekLongPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const weekLongPressTriggeredRef = useRef(false);
  const [selectedExportMonth, setSelectedExportMonth] = useState<string>(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  });

  const [isWeeklyImportModalOpen, setIsWeeklyImportModalOpen] = useState(false);
  const [importTargetDate, setImportTargetDate] = useState<string>(() => formatDateToYYYYMMDD(new Date()));
  const [selectedWeeklyIdsToImport, setSelectedWeeklyIdsToImport] = useState<string[]>([]);
  const [isOffUserModalOpen, setIsOffUserModalOpen] = useState(false);
  const [offUserViewMode, setOffUserViewMode] = useState<'TODAY_TOMORROW' | 'TODAY' | 'TOMORROW' | 'DAY_AFTER_TOMORROW' | 'CUSTOM' | 'RANGE'>('TODAY_TOMORROW');
  const [offUserSelectedDate, setOffUserSelectedDate] = useState<string>(() => formatDateToYYYYMMDD(new Date()));
  const [offUserRangeStartDate, setOffUserRangeStartDate] = useState<string>(() => { const date = new Date(); date.setDate(date.getDate() + 1); return formatDateToYYYYMMDD(date); });
  const [offUserRangeEndDate, setOffUserRangeEndDate] = useState<string>(() => { const date = new Date(); date.setDate(date.getDate() + 2); return formatDateToYYYYMMDD(date); });

  const [isQuickVesselInputOpen, setIsQuickVesselInputOpen] = useState(false);
  const [quickVesselName, setQuickVesselName] = useState('');

  const [customAlert, setCustomAlert] = useState<{ open: boolean; title: string; message: string; type?: 'info' | 'confirm' | 'monthlyDelete'; onConfirm?: () => void; onDownload?: () => void }>({
    open: false,
    title: '',
    message: '',
    type: 'info'
  });

  const showCustomAlert = useCallback((title: string, message: string) => {
    setCustomAlert({ open: true, title, message, type: 'info' });
  }, []);

  const showCustomConfirm = useCallback((title: string, message: string, onConfirm: () => void) => {
    setCustomAlert({ open: true, title, message, type: 'confirm', onConfirm });
  }, []);

  const [isAlertOpen, setIsAlertOpen] = useState(false);
  const [myAssignedTasks, setMyAssignedTasks] = useState<Task[]>([]);
  const [isNightWorkAlertOpen, setIsNightWorkAlertOpen] = useState(false);
  const [nightPendingTasks, setNightPendingTasks] = useState<Task[]>([]);
  const nightAlertSeenIds = useRef<Set<string>>(new Set());
  
  const lastTasksFetchStartedAtRef = useRef(0);
  const lastTasksFetchCompletedAtRef = useRef(0);
  const tasksFetchInFlightRef = useRef(false);
  const tasksFetchQueuedRef = useRef(false);


  const [statusChangeModal, setStatusChangeModal] = useState<{
    open: boolean;
    task: Task | null;
    targetStatus: Task['status'];
    remarks: string;
  }>({
    open: false,
    task: null,
    targetStatus: 'PENDING',
    remarks: ''
  });
  const [statusSafetyModal, setStatusSafetyModal] = useState<'START' | 'FINISH' | null>(null);
  const [statusSafetyChecks, setStatusSafetyChecks] = useState<boolean[]>([]);
  const [statusSafetyPhotoFiles, setStatusSafetyPhotoFiles] = useState<File[]>([]);
  const [statusSafetyPhotoPreviews, setStatusSafetyPhotoPreviews] = useState<string[]>([]);
  const [taskSafetyConfirmations, setTaskSafetyConfirmations] = useState<TaskSafetyConfirmation[]>([]);
  const [safetyViewerTask, setSafetyViewerTask] = useState<Task | null>(null);
  const currentTaskSafetyPhotoCount = statusChangeModal.task
    ? taskSafetyConfirmations
        .filter(row => row.task_id === statusChangeModal.task?.id)
        .reduce((total, row) => total + row.photo_paths.length, 0)
    : 0;
  const statusSafetyConfirmedRef = useRef(false);
  const [taskStatusConsents, setTaskStatusConsents] = useState<TaskStatusConsent[]>([]);
  const [selectedTaskStatusConsents, setSelectedTaskStatusConsents] = useState<TaskStatusConsent[]>([]);
  // 새로고침 버튼을 누르면 값이 바뀌어 동의 현황도 다시 조회합니다.
  const [consentRefreshKey, setConsentRefreshKey] = useState(0);

  // 목록에서 업무별 전원 동의 현황을 바로 표시
  const renderTaskConsentSummary = useCallback((task: Task) => {
    if (task.require_all_assignees_consent !== true) return null;

    const participants = getTaskParticipants(task);
    const activeRows = selectedTaskStatusConsents.filter(
      row => row.task_id === task.id && row.target_status !== task.status
    );
    const activeTarget = activeRows.length
      ? activeRows.reduce(
          (latest, row) => !latest || String(row.created_at || '') > String(latest.created_at || '') ? row : latest,
          null as TaskStatusConsent | null
        )?.target_status
      : null;
    const consentRows = activeTarget
      ? activeRows.filter(row => row.target_status === activeTarget)
      : [];
    const missingNames = participants
      .filter(person => !consentRows.some(row =>
        row.user_id === person.userId ||
        String(row.user_name || '').trim().toLowerCase() === person.name.trim().toLowerCase()
      ))
      .map(person => person.name);
    const consentCount = participants.length - missingNames.length;

    return (
      <div className="mt-1 whitespace-normal break-words text-[9px] leading-4 text-amber-700">
        <div className="font-bold">상태변경 동의 현황 : {consentCount}명 / {participants.length}명</div>
        <div>미동의자 : {missingNames.length ? missingNames.join(', ') : '없음'}</div>
      </div>
    );
  }, [getTaskParticipants, selectedTaskStatusConsents]);

  // 목록에 표시되는 전원 동의 대상 업무들의 동의 현황을 한 번에 조회
  const consentTaskIdsKey = useMemo(() => tasks
    .filter(item => item.require_all_assignees_consent === true)
    .map(item => String(item.id))
    .sort()
    .join(','), [tasks]);

  useEffect(() => {
    // 업무 상태가 실시간으로 바뀌어도 동의 대상 업무 목록이 같으면 다시 조회하지 않습니다.
    const consentTaskIds = consentTaskIdsKey ? consentTaskIdsKey.split(',') : [];

    if (consentTaskIds.length === 0) {
      setSelectedTaskStatusConsents([]);
      return;
    }

    let cancelled = false;
    const loadAllTaskConsents = async () => {
      const { data, error } = await supabase
        .from('task_status_consents')
        .select('task_id, target_status, user_id, user_name, created_at')
        .in('task_id', consentTaskIds);

      if (cancelled) return;

      if (error) {
        console.error('업무 목록 동의 현황 조회 실패:', error.message);
        setSelectedTaskStatusConsents([]);
        return;
      }

      setSelectedTaskStatusConsents((data || []) as TaskStatusConsent[]);
    };

    void loadAllTaskConsents();
    return () => { cancelled = true; };
  }, [consentTaskIdsKey, consentRefreshKey]);

  useEffect(() => {
    const task = statusChangeModal.task;
    if (!statusChangeModal.open || !task || task.require_all_assignees_consent !== true) {
      setTaskStatusConsents([]);
      return;
    }
    let cancelled = false;
    const loadConsents = async () => {
      const { data, error } = await supabase.from('task_status_consents')
        .select('task_id, target_status, user_id, user_name, created_at')
        .eq('task_id', task.id);
      if (cancelled) return;
      if (error) {
        console.error('업무 상태 동의 현황 조회 실패:', error.message);
        setTaskStatusConsents([]);
        return;
      }
      const rows = (data || []) as TaskStatusConsent[];
      setTaskStatusConsents(rows);
      // 방금 조회한 최신 동의 내역을 목록 표시에도 반영합니다 (추가 호출 없음).
      setSelectedTaskStatusConsents(prev => [...prev.filter(row => row.task_id !== task.id), ...rows]);
    };
    void loadConsents();
    return () => { cancelled = true; };
  }, [statusChangeModal.open, statusChangeModal.task?.id, statusChangeModal.task?.require_all_assignees_consent]);

  const [isVesselManagerOpen, setIsVesselManagerOpen] = useState(false);
  const [newVesselName, setNewVesselName] = useState('');
  const [editingVessel, setEditingVessel] = useState<CabinVessel | null>(null);

  const [isTeamManagerOpen, setIsTeamManagerOpen] = useState(false);
  const [newTeamName, setNewTeamName] = useState('');
  const [newTeamDept, setNewTeamDept] = useState('');
  const [newTeamMembersText, setNewTeamMembersText] = useState('');
  const [editingTeam, setEditingTeam] = useState<PresetTeam | null>(null);
  const [editTeamMembersText, setEditTeamMembersText] = useState('');

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [selectedPhotoFiles, setSelectedPhotoFiles] = useState<File[]>([]);
  const [selectedPhotoPreviews, setSelectedPhotoPreviews] = useState<string[]>([]);
  const [keptExistingPhotoPaths, setKeptExistingPhotoPaths] = useState<string[]>([]);
  const [requireAllAssigneesConsent, setRequireAllAssigneesConsent] = useState(false);
  const [qrScanEnabled, setQrScanEnabled] = useState(false);
  const statusChangeRemarksRef = useRef('');
  const [photoViewerTask, setPhotoViewerTask] = useState<Task | null>(null);

  // 👇 [여기부터 추가] QR 및 위치 관련 상태 변수들
  const [isQrModalOpen, setIsQrModalOpen] = useState(false);
  const [qrTargetTask, setQrTargetTask] = useState<Task | null>(null);
  const [pendingGpsData, setPendingGpsData] = useState<{ lat: number | null; lon: number | null } | null>(null);
  const [locationViewModal, setLocationViewModal] = useState<{ open: boolean; task: Task | null }>({ open: false, task: null });
  const [selectedWorkerForMap, setSelectedWorkerForMap] = useState<string>('');
  const [qrScanRecords, setQrScanRecords] = useState<any[]>([]);
  const [qrScanRecordsError, setQrScanRecordsError] = useState('');
  useEffect(() => {
    if (!locationViewModal.open || !locationViewModal.task?.id) { setQrScanRecords([]); setQrScanRecordsError(''); return; }
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase.from('task_qr_scan_records').select('user_name, scan_phase, latitude, longitude, scanned_at').eq('task_id', locationViewModal.task!.id).order('scanned_at', { ascending: true });
      if (!cancelled) { setQrScanRecords(error ? [] : (data || [])); setQrScanRecordsError(error?.message || ''); }
    })();
    return () => { cancelled = true; };
  }, [locationViewModal.open, locationViewModal.task?.id]);

  const [formData, setFormData] = useState({
    title: '',
    description: '',
    start_date: formatDateToYYYYMMDD(new Date()),
    end_date: formatDateToYYYYMMDD(new Date()),
    time_slot: '오전(08:00~12:00)',
    task_type: 'DAILY' as 'DAILY' | 'DAILY_OTHER' | 'WEEKLY' | 'CABIN',
    category: '',
    cargo_hold: '',
  });

  // ── 비고 전달 / 휴지통 ──
  const remarkTransferRef = useRef<TransferDraft>(EMPTY_TRANSFER_DRAFT);
  const [pendingTransfers, setPendingTransfers] = useState<RemarkTransfer[]>([]);
  const [transferPrompt, setTransferPrompt] = useState<RemarkTransfer[] | null>(null);
  const answeredTransferIdsRef = useRef<Set<string>>(new Set());
  const includedDeleteIdsRef = useRef<string[]>([]);
  const [isTrashOpen, setIsTrashOpen] = useState(false);
  const [isPendingTransferOpen, setIsPendingTransferOpen] = useState(false);
  const applySavedTasksRef = useRef<(rows: any[]) => void>(() => {});

  // 비고 저장에 성공한 뒤 호출합니다. 전달할 업무를 고르지 않았으면 아무것도 저장하지 않습니다(비고에만 남음).
  const flushRemarkTransfer = useCallback(async (task: Task, remarks: string) => {
    const draft = remarkTransferRef.current;
    remarkTransferRef.current = EMPTY_TRANSFER_DRAFT;
    const result = await saveRemarkTransfer(
      draft,
      remarks,
      { id: task.id, title: task.title, category: task.category, cargo_hold: task.cargo_hold },
      { id: currentUser?.id, name: currentUser?.name },
    );
    if (result.rows.length > 0) applySavedTasksRef.current(result.rows);
    if (!result.error && result.forwarded > 0) showCustomAlert('전달 완료', `비고를 저장하고 예정 업무 ${result.forwarded}건의 업무 내용에 넣었습니다.`);
    if (result.error) {
      showCustomAlert('전달 저장 실패', `비고는 저장되었지만 다음 업무로 전달하지 못했습니다.\n${result.error}`);
    }
  }, [currentUser, showCustomAlert]);

  // 새 업무 등록창을 열 때 한 번만 전달 목록을 조회합니다 (관리자만).
  useEffect(() => {
    if (!isModalOpen) {
      setPendingTransfers(prev => (prev.length ? [] : prev));
      setTransferPrompt(null);
      includedDeleteIdsRef.current = [];
      answeredTransferIdsRef.current = new Set();
      return;
    }
    // 미리 등록해 둔 예정 업무를 수정할 때도 확인합니다.
    if (!isAdmin || (editingTask && !canReceiveTransfer(editingTask))) return;
    let cancelled = false;
    void fetchPendingTransfers().then(list => { if (!cancelled) setPendingTransfers(list.filter(item => !editingTask || item.source_task_id !== editingTask.id)); });
    return () => { cancelled = true; };
  }, [isModalOpen, editingTask, isAdmin]);

  // 업무명(호선·화물창 포함)이 전달 대상과 맞으면 포함 여부를 묻습니다.
  useEffect(() => {
    if (!isModalOpen || (editingTask && !canReceiveTransfer(editingTask)) || !isAdmin || formData.task_type === 'CABIN' || transferPrompt) return;
    if (pendingTransfers.length === 0) return;
    const matched = matchTransfers(pendingTransfers, formData)
      .filter(item => !answeredTransferIdsRef.current.has(item.id));
    if (matched.length > 0) setTransferPrompt(matched);
  }, [pendingTransfers, formData.title, formData.category, formData.cargo_hold, formData.task_type, isModalOpen, editingTask, isAdmin, transferPrompt]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleTransferInclude = (deleteAfter: boolean) => {
    if (!transferPrompt) return;
    const items = transferPrompt;
    const block = formatTransferBlock(items);
    setFormData(prev => ({
      ...prev,
      description: prev.description.trim() ? `${prev.description.trimEnd()}\n\n${block}` : block,
    }));
    items.forEach(item => answeredTransferIdsRef.current.add(item.id));
    if (deleteAfter) includedDeleteIdsRef.current = [...includedDeleteIdsRef.current, ...items.map(item => item.id)];
    setTransferPrompt(null);
  };

  const handleTransferSkip = () => {
    if (!transferPrompt) return;
    transferPrompt.forEach(item => answeredTransferIdsRef.current.add(item.id));
    setTransferPrompt(null);
  };

  const [assignedList, setAssignedList] = useState<string[]>([]);
  const [dayWorkerList, setDayWorkerList] = useState<string[]>([]);
  const [nightWorkerList, setNightWorkerList] = useState<string[]>([]);
  const [eveningWorkerList, setEveningWorkerList] = useState<string[]>([]);
  const [cabinShiftType, setCabinShiftType] = useState<'2교대' | '3교대'>('2교대');
  const [singleWorkerInput, setSingleWorkerInput] = useState('');

  const lastAppUsersFetchAtRef = useRef(0);
  const fetchAppUsers = useCallback(async () => {
    lastAppUsersFetchAtRef.current = Date.now();
    try {
      const { data: rows, error } = await supabase.from('app_users').select('id, name, department, position, job_title, field, phone, work_status, is_suspended');
      if (error) throw error;
      if (rows) {
        // 계정 정지 인원은 인원 수, 배정 목록에서 제외
        const data = rows.filter((user: any) => !user.is_suspended);
        const today = formatDateToYYYYMMDD(new Date());
        let absenceRows: any[] = [];
        try {
          const { data: statusData, error: statusError } = await supabase
            .from('user_day_status')
            .select('user_id, status_date')
            .gte('status_date', today);
          if (statusError) throw statusError;
          absenceRows = statusData || [];
        } catch (statusError) {
          lastAppUsersFetchAtRef.current = 0; // 실패하면 다음 화면 복귀 때 바로 재시도
          console.warn('날짜별 휴무 조회 실패:', statusError);
        }

        const absenceByUser = new Map<string, string[]>();
        absenceRows.forEach((row: any) => {
          const key = String(row.user_id || '');
          const date = String(row.status_date || '').slice(0, 10);
          if (!key || !date) return;
          const dates = absenceByUser.get(key) || [];
          dates.push(date);
          absenceByUser.set(key, dates);
        });
        const usersWithAbsences = data.map((user: any) => ({
          ...user,
          absence_dates: absenceByUser.get(String(user.id || '')) || [],
        }));
        setAppUsers(usersWithAbsences);
        setAbsenceStatusLoaded(true);
        const names = data.map((u: any) => u.name?.trim()).filter(Boolean);
        setValidUserNames(names);

        const depts = Array.from(
          new Set(data.map((u: any) => u.department?.trim()).filter(Boolean))
        ) as string[];
        setDepartments(depts);
      }
    } catch (err) {
      lastAppUsersFetchAtRef.current = 0; // 실패하면 다음 화면 복귀 때 바로 재시도
      console.error('app_users 로드 실패:', err);
    }
  }, []);

  const fetchVessels = useCallback(async (useCache = false) => {
    try {
      let data = useCache ? readListCache('cache_cabin_vessels') : null;
      if (!data) {
        const result = await supabase.from('cabin_vessels').select('id, name, created_at').order('created_at', { ascending: true });
        if (result.error) throw result.error;
        data = result.data;
        if (data) writeListCache('cache_cabin_vessels', data);
      }
      if (data) {
        setVessels(data);
        if (data.length > 0) {
          setFormData((prev) => prev.category ? prev : ({ ...prev, category: data[0].name }));
        }
      }
    } catch (err) {
      console.error('vessels 로드 실패:', err);
    }
  }, []);

  const fetchTeams = useCallback(async (useCache = false) => {
    try {
      let data = useCache ? readListCache('cache_preset_teams') : null;
      if (!data) {
        const result = await supabase.from('preset_teams').select('id, name, department, members, created_at').order('created_at', { ascending: true });
        if (result.error) throw result.error;
        data = result.data;
        if (data) writeListCache('cache_preset_teams', data);
      }
      if (data) {
        setPresetTeams(data);
      }
    } catch (err) {
      console.error('preset_teams 로드 실패:', err);
    }
  }, []);

  const getCurrentTeamMembers = useCallback((team: PresetTeam) => {
    const department = String(team.department || team.name || '').trim().toLowerCase();
    const departmentMembers = appUsers.filter(user => !isFormerAppUser(user) && String(user.department || '').trim().toLowerCase() === department && user.name?.trim());
    if (departmentMembers.length) return Array.from(new Set(departmentMembers.map(user => user.name.trim())));
    return Array.from(new Set((team.members || []).map(name => String(name || '').trim()).filter(Boolean)))
      .filter(name => appUsers.some(user => !isFormerAppUser(user) && user.name.trim().toLowerCase() === name.toLowerCase()));
  }, [appUsers]);

  const getTaskReadKey = useCallback((taskId: string) => {
    const userKey = currentUser?.id || currentUser?.name || 'guest';
    return `work_task_read_${userKey}_${taskId}`;
  }, [currentUser]);

  const getTaskChangeTime = useCallback((task: Task) => {
    const value = task.updated_at || task.created_at;
    const time = value ? new Date(value).getTime() : 0;
    return Number.isFinite(time) ? time : 0;
  }, []);

  const isTaskNew = useCallback((task: Task) => {
    if (typeof window === 'undefined') return false;
    const changeTime = getTaskChangeTime(task);
    if (!changeTime) return false;

    const readAt = Number(localStorage.getItem(getTaskReadKey(task.id)) || '0');
    if (readAt > 0) return changeTime > readAt;

    const userKey = currentUser?.id || currentUser?.name || 'guest';
    const initializedAt = Number(localStorage.getItem(`work_task_n_initialized_${userKey}`) || '0');
    if (!initializedAt) return true;
    return changeTime > initializedAt;
  }, [currentUser, getTaskChangeTime, getTaskReadKey]);

  const markTaskAsRead = useCallback((task: Task) => {
    if (typeof window === 'undefined') return;
    const scrollY = window.scrollY;
    localStorage.setItem(getTaskReadKey(task.id), String(Date.now()));
    setTasks(prev => [...prev]);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        window.scrollTo(0, scrollY);
      });
    });
  }, [getTaskReadKey]);

 // 업무 카드/행 선택 시 다중 선택을 방지하고 클릭한 업무 1개만 플로팅 액션바 대상으로 선택
  const handleOpenTaskDetail = useCallback((task: Task) => {
    markTaskAsRead(task);
    setSelectedTaskIds(prev => prev.includes(task.id) && prev.length === 1 ? [] : [task.id]);
  }, [markTaskAsRead]);

  const renderTaskNewBadge = useCallback((task: Task) => {
    if (!isTaskNew(task)) return null;
    return <span className="text-[10px] font-extrabold text-red-600 ml-1">N</span>;
  }, [isTaskNew]);

  // 현재 불러온 업무의 가장 이른 날짜 (더 불러오기를 누르면 앞당겨짐)
  const tasksLoadedFromRef = useRef<string>(addDaysToDateString(formatDateToYYYYMMDD(new Date()), -TASK_WINDOW_DAYS));
  const [tasksLoadedFrom, setTasksLoadedFrom] = useState<string>(tasksLoadedFromRef.current);
  const [isLoadingOlderTasks, setIsLoadingOlderTasks] = useState(false);
  const tasksRef = useRef<Task[]>([]);
  useEffect(() => { tasksRef.current = tasks; }, [tasks]);
  const currentUserNameRef = useRef('');
  useEffect(() => { currentUserNameRef.current = String(currentUserNameForFetch || '').trim().toLowerCase(); }, [currentUserNameForFetch]);

  const fetchTasks = useCallback(async () => {
    if (tasksFetchInFlightRef.current) {
      tasksFetchQueuedRef.current = true;
      return;
    }

    tasksFetchInFlightRef.current = true;
    lastTasksFetchStartedAtRef.current = Date.now();
    setIsLoading(true);
    try {
      const { data, error } = await supabase.from('tasks').select(TASK_SELECT)
        .or(`start_date.gte.${tasksLoadedFromRef.current},end_date.gte.${tasksLoadedFromRef.current},completion_pending_review.eq.true,and(task_type.eq.CABIN,or(status.is.null,status.neq.COMPLETED))`)
        .order('start_date', { ascending: true });
      if (error) throw error;

      if (data) {
        const formatted: Task[] = data.map(normalizeTaskRow);

        const userKey = currentUserId || currentUserNameForFetch || 'guest';
        const initializedKey = `work_task_n_initialized_${userKey}`;
        if (!localStorage.getItem(initializedKey)) {
          localStorage.setItem(initializedKey, String(Date.now()));
        }

        setTasks(formatted);

        // 안전 확인 내역은 모든 직원이 조회할 수 있도록 업무 목록과 함께 읽습니다.
        try {
          setTaskSafetyConfirmations(await fetchSafetyConfirmationsForTasks(formatted));
        } catch (safetyReadError) {
          console.warn('안전 확인 내역 조회 실패(SQL 또는 조회 권한 확인):', safetyReadError);
          setTaskSafetyConfirmations([]);
        }

        let targetTasks: Task[] = [];
        if (currentUserNameForFetch) {
          const currentUserName = currentUserNameForFetch.trim().toLowerCase();
          targetTasks = formatted.filter((t) => {
            if (t.status === 'COMPLETED' || t.task_type === 'DAILY_OTHER') return false;
            const isAssigned = (t.assigned_names || []).some(name => name.trim().toLowerCase() === currentUserName);
            const isDayWorker = (t.day_workers || []).some(name => name.trim().toLowerCase() === currentUserName);
            const isEveningWorker = (t.evening_workers || []).some(name => name.trim().toLowerCase() === currentUserName);
            const isNightWorker = (t.night_workers || []).some(name => name.trim().toLowerCase() === currentUserName);
            return isAssigned || isDayWorker || isEveningWorker || isNightWorker;
          });
        } else {
          targetTasks = formatted.filter((t) => t.status !== 'COMPLETED' && t.task_type !== 'DAILY_OTHER');
        }

        setMyAssignedTasks(targetTasks);
        if (targetTasks.length > 0) setIsAlertOpen(true);

        const pendingNightTasks = isAdmin
          ? formatted.filter((t) => t.task_type === 'DAILY_OTHER' && (t.status !== 'COMPLETED' || t.completion_pending_review === true))
          : [];
        setNightPendingTasks(pendingNightTasks);
        if (!isAdmin) {
          setIsNightWorkAlertOpen(false);
          nightAlertSeenIds.current.clear();
        } else if (pendingNightTasks.length === 0) {
          setIsNightWorkAlertOpen(false);
        } else {
          const hasNewPendingNightTask = pendingNightTasks.some((t) => !nightAlertSeenIds.current.has(t.id));
          pendingNightTasks.forEach((t) => nightAlertSeenIds.current.add(t.id));
          if (hasNewPendingNightTask) setIsNightWorkAlertOpen(true);
        }
      }
    } catch (err) {
      console.error('tasks 로드 실패:', err);
    } finally {
      lastTasksFetchCompletedAtRef.current = Date.now();
      tasksFetchInFlightRef.current = false;
      setIsLoading(false);

      if (tasksFetchQueuedRef.current) {
        tasksFetchQueuedRef.current = false;
        setTimeout(() => {
          fetchTasksRef.current();
        }, 0);
      }
    }
  }, [currentUserId, currentUserNameForFetch, isAdmin]);

  // 저장 직후 업무 전체를 다시 조회하지 않고, DB가 돌려준 저장 결과만 목록에 반영합니다.
  // 결과가 없거나(권한/동시 변경) 이미 전체 조회가 진행 중이면 기존처럼 다시 조회합니다.
  // [주간 불러오기]로 만든 일일업무의 상태가 바뀌면 같은 주간업무(일자·업무명·호선·화물창 동일)도 똑같이 맞춥니다.
  // 저장은 서버가 일일업무와 함께 처리하고, 여기서는 돌려받은 주간업무 id만 화면에 반영합니다.
  const applyWeeklySync = useCallback((ids: string[], patch: Partial<Task>) => {
    if (ids.length === 0) return;
    setTasks(prev => prev.map(item => ids.includes(item.id) ? ({ ...item, ...patch } as Task) : item));
  }, []);

  const applySavedTasks = useCallback(async (rows: any[] | null | undefined, expectedCount = 1) => {
    const saved = (rows || []).filter(row => row?.id);
    if (saved.length < expectedCount || tasksFetchInFlightRef.current) {
      await fetchTasks();
      return;
    }
    setTasks(prev => {
      const merged = new Map<string, Task>(prev.map(task => [task.id, task]));
      saved.forEach(row => merged.set(row.id, normalizeTaskRow(row)));
      return Array.from(merged.values())
        .sort((a, b) => String(a.start_date || '').localeCompare(String(b.start_date || '')));
    });
  }, [fetchTasks]);

  useEffect(() => { applySavedTasksRef.current = rows => { void applySavedTasks(rows); }; }, [applySavedTasks]);

  // 삭제된 업무만 목록에서 제거합니다. 일부만 삭제됐으면 전체를 다시 조회합니다.
  const applyDeletedTasks = useCallback(async (rows: any[] | null | undefined, expectedCount: number) => {
    const deletedIds = new Set((rows || []).map(row => row?.id).filter(Boolean));
    if (deletedIds.size < expectedCount || tasksFetchInFlightRef.current) {
      await fetchTasks();
      return;
    }
    setTasks(prev => prev.filter(task => !deletedIds.has(task.id)));
  }, [fetchTasks]);

  const fetchTasksRef = useRef(fetchTasks);
  useEffect(() => {
    fetchTasksRef.current = fetchTasks;
  }, [fetchTasks]);

  const activeUsers = useMemo(() => appUsers.filter(u => !isFormerEmployee(u)), [appUsers]);
  const todayForUserStatus = formatDateToYYYYMMDD(new Date());
  const workingUsers = useMemo(() => activeUsers.filter(u => !isUserOffOnDate(u, todayForUserStatus)), [activeUsers, todayForUserStatus, isUserOffOnDate]);
  const offUsers = useMemo(() => activeUsers.filter(u => isUserOffOnDate(u, todayForUserStatus)), [activeUsers, todayForUserStatus, isUserOffOnDate]);
  const activeCabinTasks = useMemo(
    () => tasks.filter(t => t.task_type === 'CABIN' && t.status !== 'COMPLETED' && !coveredByRoster(t, todayForUserStatus)),
    [tasks, coveredByRoster, todayForUserStatus]
  );
  const rosterToday = useMemo(() => cabinDayOf(cabinMonths[todayForUserStatus.slice(0, 7)], todayForUserStatus), [cabinMonths, todayForUserStatus]);
  const cabinDayWorkers = useMemo(
    () => Array.from(new Set([...activeCabinTasks.flatMap(t => t.day_workers || []), ...rosterToday.flatMap(s => s.day.map(p => p.name))].map(n => n.trim()).filter(Boolean))),
    [activeCabinTasks, rosterToday]
  );
  const cabinEveningWorkers = useMemo(
    () => Array.from(new Set(activeCabinTasks.flatMap(t => t.evening_workers || []).map(n => n.trim()).filter(Boolean))),
    [activeCabinTasks]
  );
  const cabinNightWorkers = useMemo(
    () => Array.from(new Set([...activeCabinTasks.flatMap(t => t.night_workers || []), ...rosterToday.flatMap(s => s.night.map(p => p.name))].map(n => n.trim()).filter(Boolean))),
    [activeCabinTasks, rosterToday]
  );
  const cabinAllSet = useMemo(
    () => new Set([...cabinDayWorkers, ...cabinEveningWorkers, ...cabinNightWorkers].map(n => n.trim().toLowerCase())),
    [cabinDayWorkers, cabinEveningWorkers, cabinNightWorkers]
  );
  const processWorkers = useMemo(
    () => workingUsers.filter(u =>
      !cabinAllSet.has((u.name || '').trim().toLowerCase()) &&
      !isOperationsOrManagement(u)
    ),
    [workingUsers, cabinAllSet]
  );
  const unassignedWorkersForForm = useMemo(() => {
    if (formData.task_type !== 'DAILY') return [];
    const date = formData.start_date;
    const slot = formatShortTimeSlot(formData.time_slot);
    const occupied = new Set<string>();
    tasks.forEach(task => {
      if (task.task_type !== 'DAILY' || task.status === 'COMPLETED' || task.start_date !== date) return;
      if (editingTask && task.id === editingTask.id) return;
      const existingSlot = formatShortTimeSlot(task.time_slot);
      if (!(slot === '종일' || existingSlot === '종일' || slot === existingSlot)) return;
      (task.assigned_names || []).forEach(name => occupied.add(name.trim().toLowerCase()));
    });
    // 고른 날짜의 휴무와 CABIN 근무를 기준으로 합니다. (오늘 쉬는 사람도 그날 근무하면 나옵니다)
    const cabin = new Set([
      ...tasks.filter(t => t.task_type === 'CABIN' && t.status !== 'COMPLETED' && t.start_date <= date && (t.end_date || t.start_date) >= date && !coveredByRoster(t, date))
        .flatMap(t => [...(t.day_workers || []), ...(t.evening_workers || []), ...(t.night_workers || [])]),
      ...cabinDayOf(cabinMonths[date.slice(0, 7)], date).flatMap(ship => [...ship.day, ...ship.night].map(person => person.name)),
    ].map(name => name.trim().toLowerCase()));
    return activeUsers.filter(user => !isOperationsOrManagement(user) && !isUserOffOnDate(user, date) && !cabin.has((user.name || '').trim().toLowerCase())).map(user => user.name.trim()).filter(name =>
      name && !occupied.has(name.toLowerCase()) &&
      !assignedList.some(assigned => assigned.trim().toLowerCase() === name.toLowerCase())
    );
  }, [formData.task_type, formData.start_date, formData.time_slot, tasks, editingTask, activeUsers, isUserOffOnDate, coveredByRoster, cabinMonths, assignedList]);

  // 더 오래된 업무를 필요할 때만 추가로 불러옵니다 (이미 불러온 범위는 다시 조회하지 않음).
  const loadOlderTasks = useCallback(async (fromDate: string): Promise<Task[]> => {
    const currentFrom = tasksLoadedFromRef.current;
    if (fromDate >= currentFrom) return tasksRef.current;
    setIsLoadingOlderTasks(true);
    try {
      const { data, error } = await supabase.from('tasks').select(TASK_SELECT)
        .or(`start_date.gte.${fromDate},end_date.gte.${fromDate}`)
        .lt('start_date', currentFrom)
        .order('start_date', { ascending: true });
      if (error) throw error;
      const older = (data || []).map(normalizeTaskRow);
      const merged = new Map<string, Task>();
      tasksRef.current.forEach(task => merged.set(task.id, task));
      older.forEach(task => { if (!merged.has(task.id)) merged.set(task.id, task); });
      const mergedList = Array.from(merged.values());
      tasksRef.current = mergedList;
      setTasks(mergedList);
      tasksLoadedFromRef.current = fromDate;
      setTasksLoadedFrom(fromDate);

      // 새로 불러온 업무의 안전 확인 내역도 함께 읽습니다.
      try {
        const safetyRows = await fetchSafetyConfirmationsForTasks(older);
        if (safetyRows.length > 0) {
          setTaskSafetyConfirmations(prev => {
            const known = new Set(prev.map(row => row.id));
            return [...prev, ...safetyRows.filter(row => !known.has(row.id))];
          });
        }
      } catch { /* 안전 확인 내역은 없어도 업무 조회에는 영향 없음 */ }
      return mergedList;
    } catch (err: any) {
      showCustomAlert('이전 업무 조회 실패', `이전 업무를 불러오지 못했습니다.\n${err?.message || ''}`);
      return tasksRef.current;
    } finally {
      setIsLoadingOlderTasks(false);
    }
  }, [showCustomAlert]);

  const loadMoreHistory = useCallback((days = 30) => {
    void loadOlderTasks(addDaysToDateString(tasksLoadedFromRef.current, -days));
  }, [loadOlderTasks]);

  useEffect(() => {
    fetchAppUsers();
    fetchVessels(true);
    fetchTeams(true);
  }, [fetchAppUsers, fetchVessels, fetchTeams]);

  useEffect(() => {
    fetchTasks();
  }, [fetchTasks]);

  useEffect(() => {
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    let absenceTimer: ReturnType<typeof setTimeout> | null = null;
    const channel = supabase
      .channel('public:tasks')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tasks' },
        (payload: any) => {
          const me = currentUserNameRef.current;
          const involvesMe = (row: any) => !!row && !!me && [row.assigned_names, row.day_workers, row.evening_workers, row.night_workers]
            .some(list => toNameList(list).some(name => name.trim().toLowerCase() === me));

          // 삭제: 목록에서만 제거 (DB 재조회 없음)
          if (payload?.eventType === 'DELETE') {
            const deletedId = payload?.old?.id;
            if (deletedId) {
              setTasks(prev => prev.filter(task => task.id !== deletedId));
              setSelectedTaskIds(prev => prev.filter(id => id !== deletedId));
              return;
            }
          }

          // 추가/수정: 나와 관련된 업무, 야간업무, 정보가 불완전한 경우에는 기존처럼 다시 조회(알림 유지)하고,
          // 그 외에는 받은 값으로 목록만 갱신해서 DB 호출을 아낍니다.
          const row = payload?.new;
          const before = row?.id ? tasksRef.current.find(task => task.id === row.id) : undefined;
          const needsRefetch = !row?.id || !row.title || row.task_type === 'DAILY_OTHER' || involvesMe(row) || involvesMe(before);
          if (!needsRefetch) {
            const normalized = normalizeTaskRow(row);
            const from = tasksLoadedFromRef.current;
            const inWindow = (row.start_date || '') >= from || (row.end_date || '') >= from || row.completion_pending_review === true ||
              (row.task_type === 'CABIN' && row.status !== 'COMPLETED');
            setTasks(prev => {
              const index = prev.findIndex(task => task.id === row.id);
              if (index >= 0) {
                const patch: any = {};
                Object.keys(row).forEach(key => { patch[key] = (normalized as any)[key]; });
                const next = [...prev];
                next[index] = { ...prev[index], ...patch };
                return next;
              }
              return inWindow ? [...prev, normalized] : prev;
            });
            return;
          }

          const eventAt = Date.now();
          if (refreshTimer) clearTimeout(refreshTimer);
          refreshTimer = setTimeout(() => {
            refreshTimer = null;
            if (lastTasksFetchStartedAtRef.current >= eventAt) return;
            fetchTasksRef.current();
          }, 300);
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'user_day_status' },
        () => {
          // 여러 날짜를 한꺼번에 저장하면 날짜 수만큼 알림이 오므로 한 번으로 묶습니다.
          // 화면이 가려져 있으면 조회하지 않고, 돌아왔을 때 조회하도록 표시만 합니다.
          lastAppUsersFetchAtRef.current = 0;
          if (absenceTimer) clearTimeout(absenceTimer);
          absenceTimer = setTimeout(() => {
            absenceTimer = null;
            if (document.visibilityState === 'visible') void fetchAppUsers();
          }, 500);
        }
      )
      .subscribe();

    const refreshAbsencesWhenVisible = () => {
      if (document.visibilityState !== 'visible') return;
      // focus와 visibilitychange가 연달아 발생해도 한 번만, 그리고 5분에 한 번만 다시 조회합니다.
      if (Date.now() - lastAppUsersFetchAtRef.current < APP_USERS_REFRESH_MS) return;
      void fetchAppUsers();
    };
    window.addEventListener('focus', refreshAbsencesWhenVisible);
    document.addEventListener('visibilitychange', refreshAbsencesWhenVisible);

    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      if (absenceTimer) clearTimeout(absenceTimer);
      window.removeEventListener('focus', refreshAbsencesWhenVisible);
      document.removeEventListener('visibilitychange', refreshAbsencesWhenVisible);
      supabase.removeChannel(channel as any);
    };
  }, []);

  // 예정 업무가 있는 달의 근무표를 받아 휴무자를 확인합니다. (올라온 근무표가 있는 달만, 10분에 한 번까지)
  const uploadedMonths = Object.values(cabinMonths)[0]?.months;
  const upcomingMonths = Array.from(new Set(tasks.filter(task => task.task_type === 'DAILY' && task.status !== 'COMPLETED' && task.start_date >= todayForUserStatus).map(task => task.start_date.slice(0, 7))))
    .filter(month => uploadedMonths?.includes(month)).join(',');
  useEffect(() => { if (upcomingMonths) upcomingMonths.split(',').forEach(month => { void loadCabinMonth(month); }); }, [upcomingMonths, loadCabinMonth]);
  // 휴무자 조회 창에서 보는 날짜의 근무표
  const offModalRange = offUserViewMode === 'RANGE' ? [offUserRangeStartDate, offUserRangeEndDate] : offUserViewMode === 'CUSTOM' ? [offUserSelectedDate, offUserSelectedDate] : [todayForUserStatus, shiftDate(todayForUserStatus, 2)];
  const offModalMonths = isOffUserModalOpen ? (uploadedMonths || []).filter(month => month >= offModalRange[0].slice(0, 7) && month <= offModalRange[1].slice(0, 7)).join(',') : '';
  useEffect(() => { if (offModalMonths) offModalMonths.split(',').forEach(month => { void loadCabinMonth(month); }); }, [offModalMonths, loadCabinMonth]);

  useEffect(() => {
    if (!absenceStatusLoaded || isLoading || absenceReconcileInFlightRef.current) return;
    const today = formatDateToYYYYMMDD(new Date());
    const candidates = tasks.filter(task =>
      task.task_type === 'DAILY' &&
      task.status !== 'COMPLETED' &&
      task.start_date >= today &&
      (task.assigned_names || []).some(name => {
        const user = appUsers.find(item => item.name?.trim().toLowerCase() === name.trim().toLowerCase());
        return isUserOffOnDate(user, task.start_date);
      })
    );
    if (!candidates.length) return;

    absenceReconcileInFlightRef.current = true;
    void (async () => {
      const changedTasks: Task[] = [];
      const pending: { task: Task; removedNames: string[] }[] = [];
      const excludedNames = new Set<string>();
      try {
        for (const task of candidates) {
          const originalNames = task.assigned_names || [];
          const removedNames = originalNames.filter(name => {
            const user = appUsers.find(item => item.name?.trim().toLowerCase() === name.trim().toLowerCase());
            return isUserOffOnDate(user, task.start_date);
          });
          const nextNames = originalNames.filter(name => {
            const user = appUsers.find(item => item.name?.trim().toLowerCase() === name.trim().toLowerCase());
            return !isUserOffOnDate(user, task.start_date);
          });
          if (nextNames.length === originalNames.length) continue;
          pending.push({ task: { ...task, assigned_names: nextNames }, removedNames });
        }
        if (pending.length === 0) return;
        const { data: savedIds, error } = await excludeTaskWorkers(pending.map(({ task }) => ({ id: task.id, assigned_names: task.assigned_names || [] })));
        if (error) console.error('휴무자 업무 배정 자동 제외 실패:', error.message);
        const savedIdSet = new Set(savedIds.map(row => row.id));
        for (const { task, removedNames } of pending) {
          if (!savedIdSet.has(task.id)) continue;
          removedNames.forEach(name => excludedNames.add(`${name}(${task.start_date.slice(5).replace('-', '/')} ${restCodeOf(appUsers.find(item => item.name?.trim().toLowerCase() === name.trim().toLowerCase()), task.start_date)})`));
          changedTasks.push(task);
        }
        if (changedTasks.length) {
          setTasks(prev => prev.map(task => changedTasks.find(changed => changed.id === task.id) || task));
          showCustomAlert('휴무자 자동 제외', `${Array.from(excludedNames).join(', ')}는 휴무자로 업무에서 제외되었습니다.`);
        }
      } finally {
        absenceReconcileInFlightRef.current = false;
      }
    })();
  }, [absenceStatusLoaded, isLoading, tasks, appUsers, showCustomAlert, isUserOffOnDate, restCodeOf]);

  const canModifyTaskStatus = useCallback((task: Task) => {
    if (isAdmin) return true;

    if (task.task_type === 'WEEKLY' && task.require_all_assignees_consent !== true) return false;
    if (!currentUser || !currentUser.name) return false;

    const name = currentUser.name.trim().toLowerCase();

    const assigned = (task.assigned_names || []).map(n => n.trim().toLowerCase());
    const day = (task.day_workers || []).map(n => n.trim().toLowerCase());
    const evening = (task.evening_workers || []).map(n => n.trim().toLowerCase());
    const night = (task.night_workers || []).map(n => n.trim().toLowerCase());

    const isAssigned =
      assigned.includes(name) ||
      day.includes(name) ||
      evening.includes(name) ||
      night.includes(name);

    // 최종 완료 확인 대기 중에는 일반 직원의 상태 변경을 차단
    if (task.completion_pending_review === true) return false;

    return isAssigned;
}, [isAdmin, currentUser]);

 const wasCompletedHistoryRemarksEdited = useCallback((task: Task) => (
    task.status === 'COMPLETED' &&
    (
      task.completion_pending_review !== true ||
      task.task_type === 'DAILY_OTHER'
    ) &&
    Boolean(task.remarks_edited_at)
  ), []);

  const handleAddVessel = useCallback(async () => {
    if (!isAdmin) { showCustomAlert('권한 없음', '관리자 권한이 없습니다.'); return; }
    if (!newVesselName.trim()) return;
    try {
      const { error } = await supabase.from('cabin_vessels').insert([{ name: newVesselName.trim() }]);
      if (error) throw error;
      setNewVesselName('');
      fetchVessels();
      showCustomAlert('성공', '호선이 추가되었습니다.');
    } catch (err: any) { showCustomAlert('오류', `호선 추가 실패: ${err.message}`); }
  }, [isAdmin, newVesselName, fetchVessels, showCustomAlert]);

  const handleQuickAddVessel = useCallback(async () => {
    if (!isAdmin) { showCustomAlert('권한 없음', '관리자 권한이 없습니다.'); return; }
    if (!quickVesselName.trim()) return;
    try {
      const { error } = await supabase.from('cabin_vessels').insert([{ name: quickVesselName.trim() }]);
      if (error) throw error;
      const addedName = quickVesselName.trim();
      setQuickVesselName('');
      setIsQuickVesselInputOpen(false);
      await fetchVessels();
      setFormData(prev => ({ ...prev, category: addedName }));
      showCustomAlert('성공', '새 호선이 추가되고 선택되었습니다.');
    } catch (err: any) { showCustomAlert('오류', `호선 추가 실패: ${err.message}`); }
  }, [isAdmin, quickVesselName, fetchVessels, showCustomAlert]);

  const handleUpdateVessel = useCallback(async (id: string, name: string) => {
    if (!isAdmin) { showCustomAlert('권한 없음', '관리자 권한이 없습니다.'); return; }
    if (!name.trim()) return;
    try {
      const { error } = await supabase.from('cabin_vessels').update({ name: name.trim() }).eq('id', id);
      if (error) throw error;
      setEditingVessel(null);
      fetchVessels();
      showCustomAlert('성공', '호선 정보가 수정되었습니다.');
    } catch (err: any) { showCustomAlert('오류', `호선 수정 실패: ${err.message}`); }
  }, [isAdmin, fetchVessels, showCustomAlert]);

  const handleDeleteVessel = useCallback(async (id: string) => {
    if (!isAdmin) { showCustomAlert('권한 없음', '관리자 권한이 없습니다.'); return; }
    showCustomConfirm('호선 삭제', '이 호선을 삭제하시겠습니까?', async () => {
      try {
        const vesselToDelete = vessels.find((v) => v.id === id);
        const { error } = await supabase.from('cabin_vessels').delete().eq('id', id);
        if (error) throw error;
        if (vesselToDelete && cabinSubTab === vesselToDelete.name) setCabinSubTab('ALL');
        if (vesselToDelete && tableFilterVessel === vesselToDelete.name) setTableFilterVessel('ALL');
        await fetchVessels();
        showCustomAlert('완료', '호선이 삭제되었습니다. 기존 업무 기록의 호선명은 유지됩니다.');
      } catch (err: any) { showCustomAlert('오류', `호선 삭제 실패: ${err.message}`); }
    });
  }, [isAdmin, showCustomConfirm, fetchVessels, showCustomAlert, vessels, cabinSubTab, tableFilterVessel]);

  const handleAddTeam = useCallback(async () => {
    if (!isAdmin) { showCustomAlert('권한 없음', '관리자 권한이 없습니다.'); return; }
    if (!newTeamName.trim()) { showCustomAlert('입력 오류', 'Team 이름을 입력해주세요.'); return; }
    
    const members = newTeamMembersText.split(',').map(m => m.trim()).filter(Boolean);

    try {
      const { error } = await supabase.from('preset_teams').insert([{ 
        name: newTeamName.trim(), 
        department: newTeamDept.trim() || null,
        members 
      }]);
      if (error) throw error;
      setNewTeamName('');
      setNewTeamDept('');
      setNewTeamMembersText('');
      fetchTeams();
      showCustomAlert('성공', 'Team이 추가되었습니다.');
    } catch (err: any) { showCustomAlert('오류', `Team 추가 실패: ${err.message}`); }
  }, [isAdmin, newTeamName, newTeamMembersText, newTeamDept, fetchTeams, showCustomAlert]);

  const handleUpdateTeam = useCallback(async (id: string) => {
    if (!isAdmin) { showCustomAlert('권한 없음', '관리자 권한이 없습니다.'); return; }
    if (!editingTeam || !editingTeam.name.trim()) return;

    const members = editTeamMembersText.split(',').map(m => m.trim()).filter(Boolean);

    try {
      const { error } = await supabase.from('preset_teams').update({ 
        name: editingTeam.name.trim(), 
        department: editingTeam.department?.trim() || null,
        members 
      }).eq('id', id);
      if (error) throw error;
      setEditingTeam(null);
      setEditTeamMembersText('');
      fetchTeams();
      showCustomAlert('성공', 'Team 정보가 수정되었습니다.');
    } catch (err: any) { showCustomAlert('오류', `Team 수정 실패: ${err.message}`); }
  }, [isAdmin, editingTeam, editTeamMembersText, fetchTeams, showCustomAlert]);

  const handleDeleteTeam = useCallback(async (id: string) => {
    if (!isAdmin) { showCustomAlert('권한 없음', '관리자 권한이 없습니다.'); return; }
    showCustomConfirm('Team 삭제', '해당 Team을 정말 삭제하시겠습니까?', async () => {
      try {
        const { error } = await supabase.from('preset_teams').delete().eq('id', id);
        if (error) throw error;
        fetchTeams();
        showCustomAlert('완료', 'Team이 삭제되었습니다.');
      } catch (err: any) { showCustomAlert('오류', `Team 삭제 실패: ${err.message}`); }
    });
  }, [isAdmin, showCustomConfirm, fetchTeams, showCustomAlert]);

  const handleSelectDepartmentUsersToNewTeam = useCallback((dept: string) => {
    setNewTeamDept(dept);
    const deptMembers = appUsers.filter(u => u.department === dept).map(u => u.name.trim()).filter(Boolean);
    setNewTeamMembersText(deptMembers.join(', '));
  }, [appUsers]);

  const handleCallWorker = useCallback((workerName: string) => {
    const worker = appUsers.find((u) => u.name?.trim().toLowerCase() === workerName.trim().toLowerCase());
    const phone = worker?.phone?.trim();
    if (!phone) {
      showCustomAlert('전화 연결', `${workerName}님의 전화번호가 등록되어 있지 않습니다.`);
      return;
    }
    showCustomConfirm('전화 연결', `${workerName}님에게 전화 연결 하시겠습니까?`, () => {
      window.location.href = `tel:${phone.replace(/[^0-9+]/g, '')}`;
    });
  }, [appUsers, showCustomAlert, showCustomConfirm]);

  const handleNextStatus = useCallback((e: React.MouseEvent, task: Task) => {
    e.stopPropagation();
    setStatusChangeModal({
      open: true,
      task: task,
      targetStatus: task.status,
      remarks: task.remarks || ''
    });
    statusChangeRemarksRef.current = task.remarks || '';
  }, []);

// 👇 [여기부터 추가] QR 스캔 완료 시 GPS 임시 저장 후 기존 안전서약 모달 호출
  const handleQrScanComplete = useCallback((scannedData: { qrText: string; latitude: number | null; longitude: number | null }) => {
    if (!qrTargetTask) return;

    const nextStatus: Task['status'] = qrTargetTask.status === 'PENDING' ? 'IN_PROGRESS' : 'COMPLETED';

    setPendingGpsData({ lat: scannedData.latitude, lon: scannedData.longitude });

    setStatusChangeModal({
      open: false,
      task: qrTargetTask,
      targetStatus: nextStatus,
      remarks: qrTargetTask.remarks || ''
    });
    statusChangeRemarksRef.current = qrTargetTask.remarks || ''; 

    setStatusSafetyChecks([]);
    setStatusSafetyModal(nextStatus === 'IN_PROGRESS' ? 'START' : 'FINISH');
  }, [qrTargetTask]);

  // 종료 QR 상태변경 창을 닫을 때 임시 GPS/선택 상태를 정리하고 일일업무 목록을 다시 조회합니다.
  const handleCloseStatusChangeModal = useCallback(() => {
    const isQrFinishModal =
      !!pendingGpsData &&
      statusChangeModal.task?.task_type === 'DAILY' &&
      statusChangeModal.targetStatus === 'COMPLETED';

    setStatusChangeModal({ open: false, task: null, targetStatus: 'PENDING', remarks: '' });

    if (isQrFinishModal) {
      setPendingGpsData(null);
      setSelectedTaskIds([]);
      void fetchTasks();
    }
  }, [pendingGpsData, statusChangeModal.task, statusChangeModal.targetStatus, fetchTasks]);

  const handleConfirmStatusChange = useCallback(async () => {
    if (!statusChangeModal.task) return;
    const task = statusChangeModal.task;
    const nextStatus = statusChangeModal.targetStatus;
    const remarks = statusChangeRemarksRef.current;
    const isNightTask = task.task_type === 'DAILY_OTHER';
    const isCompletedHistory =
      task.status === 'COMPLETED' &&
      (task.completion_pending_review !== true || isNightTask);
    const isAssignedWorker = (task.assigned_names || []).some(name =>
      name.trim().toLowerCase() === (currentUser?.name || '').trim().toLowerCase()
    );
    const isAdminUser = ['SUPER_ADMIN', 'WORK_ADMIN', 'ADMIN', '최고 관리자', '총 관리자', '업무 관리자', '관리자']
      .includes(currentUser?.role || '');
    const canEditCompletedNightRemarks =
      task.task_type === 'DAILY_OTHER' &&
      task.status === 'COMPLETED' &&
      (isAdminUser || isAssignedWorker);

    if (!canModifyTaskStatus(task) && !canEditCompletedNightRemarks) {
      showCustomAlert('권한 없음', '해당 업무의 당사자 또는 관리자만 변경할 수 있습니다.');
      return;
    }

    if (isCompletedHistory) {
      const previousRemarks = task.remarks || '';
      const nextRemarks = remarks || '';
      if (previousRemarks === nextRemarks) {
        const draft = remarkTransferRef.current;
        if (hasTransferTarget(draft) && nextRemarks.trim()) {
          void flushRemarkTransfer(task, nextRemarks);
          setStatusChangeModal({ open: false, task: null, targetStatus: 'PENDING', remarks: '' });
          showCustomAlert('전달 완료', '비고를 다음 업무로 전달했습니다.');
          return;
        }
        setStatusChangeModal({ open: false, task: null, targetStatus: 'PENDING', remarks: '' });
        return;
      }

      try {
        const remarksEditedAt = new Date().toISOString();
        const { data, error } = await updateTask(task.id, {
          remarks: nextRemarks,
          remarks_edited_at: remarksEditedAt,
        }, { ifStatus: 'COMPLETED' });
        if (error) throw error;
        if (!data) throw new Error('저장된 업무를 확인할 수 없습니다. 권한 또는 완료 상태를 확인해 주세요.');

        setTasks(prev => prev.map(item => item.id === task.id
          ? { ...item, remarks: nextRemarks, remarks_edited_at: data.remarks_edited_at || remarksEditedAt }
          : item));
        setStatusChangeModal({ open: false, task: null, targetStatus: 'PENDING', remarks: '' });
        void flushRemarkTransfer(task, nextRemarks);
        showCustomAlert('저장 완료', '비고가 수정되었습니다. 완료이력은 그대로 유지됩니다.');
      } catch (err: any) {
        showCustomAlert('오류', `비고 수정 실패: ${err.message}`);
      }
      return;
    }

    const isQrFinishScan = !!pendingGpsData && task.task_type === 'DAILY' &&
      task.qr_scan_enabled === true && task.status === 'IN_PROGRESS' && nextStatus === 'COMPLETED';
    const needsDailySafetyConfirmation =
      task.task_type === 'DAILY' &&
      ((task.status === 'PENDING' && nextStatus === 'IN_PROGRESS') ||
       (task.status === 'IN_PROGRESS' && nextStatus === 'COMPLETED'));

    if (needsDailySafetyConfirmation && !statusSafetyConfirmedRef.current) {
      setStatusSafetyChecks([]);
      setStatusSafetyModal(
        task.status === 'PENDING' && nextStatus === 'IN_PROGRESS' ? 'START' : 'FINISH'
      );
      return;
    }
    if (statusSafetyConfirmedRef.current) {
      statusSafetyConfirmedRef.current = false;
    }

    // 종료 QR은 본인 동의로 처리합니다. 다른 담당자의 동의와 무관하게
    // 비고가 작성된 경우에만 비고 저장 버튼이 노출되며 저장 후 창을 닫습니다.
    if (isQrFinishScan) {
      if (!remarks.trim()) {
        showCustomAlert('비고 입력', '비고를 작성한 후 저장 및 닫기를 눌러주세요.');
        return;
      }
      try {
        const { data: savedRow, error: remarksError } = await updateTask(task.id, {
          status: 'COMPLETED',
          remarks,
          completion_pending_review: true,
          completed_by_id: null,
          completed_by_name: null,
          completed_at: null,
          latitude: pendingGpsData.lat,
          longitude: pendingGpsData.lon,
          qr_scanned_at: new Date().toISOString(),
          qr_scanned_by: currentUser?.name || null,
        }, { ifStatus: 'IN_PROGRESS' });
        if (remarksError) throw remarksError;
        setTasks(prev => prev.map(item => item.id === task.id ? {
          ...item, status: 'COMPLETED', remarks, completion_pending_review: true,
          completed_by_id: undefined, completed_by_name: undefined, completed_at: undefined,
          latitude: pendingGpsData.lat, longitude: pendingGpsData.lon,
          qr_scanned_at: new Date().toISOString(), qr_scanned_by: currentUser?.name || null,
        } : item));
        setPendingGpsData(null);
        setStatusChangeModal({ open: false, task: null, targetStatus: 'PENDING', remarks: '' });
        setSelectedTaskIds([]);
        await applySavedTasks([savedRow]);
        void flushRemarkTransfer(task, remarks);
        showCustomAlert('저장 완료', '종료 QR 동의와 비고가 저장되었습니다.');
      } catch (err: any) {
        showCustomAlert('저장 오류', `종료 QR 동의는 등록되었으나 비고 저장에 실패했습니다: ${err.message}`);
      }
      return;
    }

    const isChangingStatus = nextStatus !== task.status;
    if (task.require_all_assignees_consent === true && isChangingStatus) {
      const participants = getTaskParticipants(task);
      if (participants.length === 0) {
        showCustomAlert('전원 동의 제한', '업무 담당자가 지정되어 있지 않아 상태를 변경할 수 없습니다.');
        return;
      }

      const currentParticipant = participants.find(item =>
        item.name.trim().toLowerCase() === String(currentUser?.name || '').trim().toLowerCase()
      );
      if (!currentParticipant) {
        showCustomAlert('동의 권한 없음', '전원 동의 방식의 상태 변경은 해당 업무에 배정된 담당자만 동의할 수 있습니다.');
        return;
      }

      const alreadyConsented = taskStatusConsents.some(row =>
        row.target_status === nextStatus && row.user_id === currentParticipant.userId
      );
      if (!alreadyConsented) {
        try {
          const { error: consentError } = await supabase.from('task_status_consents').upsert({
            task_id: task.id,
            target_status: nextStatus,
            user_id: currentParticipant.userId,
            user_name: currentParticipant.name,
          }, { onConflict: 'task_id,target_status,user_id' });
          if (consentError) throw consentError;
        } catch (err: any) {
          showCustomAlert('동의 저장 오류', `상태 변경 동의를 저장하지 못했습니다: ${err.message}`);
          return;
        }
      }
      // QR 스캔으로 동의한 직원의 좌표 기록은 전원 동의 완료 여부와 무관하게
      // 해당 직원의 스캔 시점에 직원별 테이블에 저장한다.
      if (pendingGpsData && task.qr_scan_enabled === true) {
        try {
          const { error: scanRecordError } = await supabase.from('task_qr_scan_records').upsert({
            task_id: task.id,
            scan_phase: task.status === 'PENDING' ? 'START' : 'FINISH',
            user_name: currentParticipant.name || currentUser?.name || '이름 미확인',
            latitude: pendingGpsData.lat,
            longitude: pendingGpsData.lon,
            scanned_at: new Date().toISOString(),
          }, { onConflict: 'task_id,scan_phase,user_name' });
          if (scanRecordError) throw scanRecordError;
        } catch (scanRecordError: any) {
          showCustomAlert('QR 위치 기록 저장 실패', `상태 동의는 처리되었으나 직원별 QR 기록 저장에 실패했습니다.\n${scanRecordError.message}`);
          return;
        }
      }

      const { data: consentRows, error: consentReadError } = await supabase.from('task_status_consents')
        .select('task_id, target_status, user_id, user_name, created_at')
        .eq('task_id', task.id)
        .eq('target_status', nextStatus);
      if (consentReadError) {
        showCustomAlert('동의 현황 조회 오류', `동의 현황을 확인하지 못했습니다: ${consentReadError.message}`);
        return;
      }
      const rows = (consentRows || []) as TaskStatusConsent[];
      setTaskStatusConsents(prev => [
        ...prev.filter(row => row.target_status !== nextStatus),
        ...rows,
      ]);
      setSelectedTaskStatusConsents(prev => [
        ...prev.filter(row => row.task_id !== task.id),
        ...rows,
      ]);
      const consentedIds = new Set(rows.map(row => row.user_id));
      const missingNames = participants.filter(person => !consentedIds.has(person.userId)).map(person => person.name);

      if (missingNames.length > 0) {
        // 종료 QR 스캔으로 이미 본인 동의가 등록된 경우, 비고도 함께 저장하고 창을 닫습니다.
        if (isQrFinishScan) {
          try {
            const { data: savedRow, error: remarksError } = await updateTask(task.id, { remarks });
            if (remarksError) throw remarksError;
            setTasks(prev => prev.map(item => item.id === task.id ? { ...item, remarks } : item));
            setStatusChangeModal({ open: false, task: null, targetStatus: 'PENDING', remarks: '' });
            setPendingGpsData(null);
            setSelectedTaskIds([]);
            await applySavedTasks([savedRow]);
            void flushRemarkTransfer(task, remarks);
            showCustomAlert(
              'QR 동의 및 비고 저장 완료',
              `${currentParticipant.name}님 종료 QR 동의와 비고가 저장되었습니다.\n현재 ${participants.length - missingNames.length}/${participants.length}명 동의\n미동의: ${missingNames.join(', ')}`
            );
            return;
          } catch (err: any) {
            showCustomAlert('저장 오류', `QR 동의는 등록되었으나 비고 저장에 실패했습니다: ${err.message}`);
            return;
          }
        }
        showCustomAlert(
          '동의 등록 완료',
          `${currentParticipant.name}님 동의가 등록되었습니다.\n현재 ${participants.length - missingNames.length}/${participants.length}명 동의\n미동의: ${missingNames.join(', ')}`
        );
        return;
      }

      try {
        const statusPayload: Record<string, any> = {
          status: nextStatus,
          remarks,
          ...(pendingGpsData ? {
            latitude: pendingGpsData.lat,
            longitude: pendingGpsData.lon,
            qr_scanned_at: new Date().toISOString(),
            qr_scanned_by: currentUser?.name || null,
          } : {}),
          ...(nextStatus === 'COMPLETED' && (task.task_type === 'DAILY' || task.task_type === 'DAILY_OTHER')
            ? {
                completion_pending_review: true,
                completed_by_id: null,
                completed_by_name: null,
                completed_at: null,
              }
            : {}),
        };
        const { data: updatedTask, weeklyIds, error: statusError } = await updateTask(
          task.id, statusPayload, { ifStatus: task.status, weekly: true }
        );
        if (statusError) throw statusError;
        if (!updatedTask) {
          await fetchTasks();
          showCustomAlert('상태 변경 확인', '다른 사용자가 먼저 상태를 변경했습니다. 최신 업무 상태를 확인해 주세요.');
          return;
        }

        const { error: clearConsentError } = await supabase.from('task_status_consents')
          .delete().eq('task_id', task.id);
        if (clearConsentError) {
          console.warn('상태 변경 후 동의 기록 초기화 실패:', task.id, clearConsentError.message);
        }
        setTaskStatusConsents([]);
        setSelectedTaskStatusConsents(prev => prev.filter(row => row.task_id !== task.id));
        setStatusChangeModal({ open: false, task: null, targetStatus: 'PENDING', remarks: '' });
        setSelectedTaskIds([]);
        await applySavedTasks([updatedTask]);
        applyWeeklySync(weeklyIds, { status: nextStatus });
        void flushRemarkTransfer(task, remarks);
        showCustomAlert(
          nextStatus === 'COMPLETED' && (task.task_type === 'DAILY' || task.task_type === 'DAILY_OTHER')
            ? '완료 확인 대기'
            : '전원 동의 완료',
          nextStatus === 'COMPLETED' && (task.task_type === 'DAILY' || task.task_type === 'DAILY_OTHER')
            ? '담당자 전원이 완료에 동의했습니다. 관리자 최종 확인을 기다립니다.'
            : `담당자 전원이 동의하여 업무 상태가 ${nextStatus === 'PENDING' ? '대기' : nextStatus === 'IN_PROGRESS' ? '진행중' : '완료'}(으)로 변경되었습니다.`
        );
      } catch (err: any) {
        showCustomAlert('오류', `상태 변경 실패: ${err.message}`);
      }
      return;
    }

   if ((task.task_type === 'DAILY' || task.task_type === 'DAILY_OTHER') && nextStatus === 'COMPLETED') {
      try {
        const { data: savedRow, weeklyIds, error } = await updateTask(task.id, {
          status: 'COMPLETED',
          remarks,
          ...(pendingGpsData ? {
            latitude: pendingGpsData.lat,
            longitude: pendingGpsData.lon,
            qr_scanned_at: new Date().toISOString(),
            qr_scanned_by: currentUser?.name || null,
          } : {}),
          completion_pending_review: true,
          completed_by_id: null,
          completed_by_name: null,
          completed_at: null,
        }, { weekly: true });
        if (error) throw error;
        if (pendingGpsData && task.qr_scan_enabled === true) {
          const { error: scanRecordError } = await supabase.from('task_qr_scan_records').upsert({
            task_id: task.id, scan_phase: task.status === 'PENDING' ? 'START' : 'FINISH',
            user_name: currentUser?.name || '이름 미확인', latitude: pendingGpsData.lat, longitude: pendingGpsData.lon,
            scanned_at: new Date().toISOString(),
          }, { onConflict: 'task_id,scan_phase,user_name' });
          if (scanRecordError) showCustomAlert('QR 위치 기록 저장 실패', `업무 상태는 저장되었으나 직원별 QR 기록을 저장하지 못했습니다.\n${scanRecordError.message}`);
        }
        setPendingGpsData(null);
        setStatusChangeModal({ open: false, task: null, targetStatus: 'PENDING', remarks: '' });
        setSelectedTaskIds([]);
        await applySavedTasks([savedRow]);
        applyWeeklySync(weeklyIds, { status: 'COMPLETED' });
        void flushRemarkTransfer(task, remarks);
        showCustomAlert('완료 확인 대기', '업무가 완료 확인 대기 상태로 저장되었습니다. 관리자 최종 확인 후 완료이력으로 이동됩니다.');
      } catch (err: any) {
        showCustomAlert('오류', `완료 상태 저장 실패: ${err.message}`);
      }
      return;
    }

    setTasks(prev => prev.map(item => item.id === task.id
      ? { ...item, status: nextStatus, remarks, completion_pending_review: false }
      : item));

    try {
      const { data: savedRow, weeklyIds, error } = await updateTask(task.id, {
        status: nextStatus,
        remarks,
        ...(pendingGpsData ? {
          latitude: pendingGpsData.lat,
          longitude: pendingGpsData.lon,
          qr_scanned_at: new Date().toISOString(),
          qr_scanned_by: currentUser?.name || null,
        } : {}),
        ...((task.task_type === 'DAILY' || task.task_type === 'DAILY_OTHER') ? { completion_pending_review: false } : {}),
      }, { weekly: true });
      if (error) throw error;
      if (pendingGpsData && task.qr_scan_enabled === true) {
        const { error: scanRecordError } = await supabase.from('task_qr_scan_records').upsert({
          task_id: task.id, scan_phase: task.status === 'PENDING' ? 'START' : 'FINISH',
          user_name: currentUser?.name || '이름 미확인', latitude: pendingGpsData.lat, longitude: pendingGpsData.lon,
          scanned_at: new Date().toISOString(),
        }, { onConflict: 'task_id,scan_phase,user_name' });
        if (scanRecordError) showCustomAlert('QR 위치 기록 저장 실패', `업무 상태는 저장되었으나 직원별 QR 기록을 저장하지 못했습니다.\n${scanRecordError.message}`);
      }
      setPendingGpsData(null);
      setStatusChangeModal({ open: false, task: null, targetStatus: 'PENDING', remarks: '' });
      await applySavedTasks([savedRow]);
      applyWeeklySync(weeklyIds, { status: nextStatus });
      void flushRemarkTransfer(task, remarks);
      showCustomAlert('성공', '업무 상태 및 비고란이 업데이트 되었습니다.');
    } catch (err: any) {
      showCustomAlert('오류', `상태 변경 실패: ${err.message}`);
    }
  }, [
    statusChangeModal, canModifyTaskStatus, getTaskParticipants, taskStatusConsents,
    currentUser, fetchTasks, applySavedTasks, showCustomAlert, pendingGpsData, flushRemarkTransfer,
    applyWeeklySync,
  ]);

  const renderStatusBadge = useCallback((task: Task) => {
    const statusConfig = {
      PENDING: { label: '대기', bg: 'bg-amber-100 text-amber-800 border-amber-300 hover:bg-amber-200', icon: AlertCircle },
      IN_PROGRESS: { label: '진행중', bg: 'bg-emerald-500 text-white border-emerald-600 hover:bg-emerald-600 shadow-xs', icon: PlayCircle },
      COMPLETED: { label: '완료', bg: 'bg-slate-200 text-slate-700 border-slate-300 hover:bg-slate-300', icon: CheckCircle2 },
    };
    const config = statusConfig[task.status] || statusConfig.PENDING;
    const Icon = config.icon;

    return (
      <button
        type="button"
        onClick={(e) => handleNextStatus(e, task)}
        title="클릭 시 상태 및 비고란 변경 모달 호출"
        className={`px-1.5 py-0.5 rounded-full border text-[9px] font-bold flex items-center gap-0.5 transition-all shrink-0 ${config.bg}`}
      >
        <Icon className="h-2.5 w-2.5" />
        <span>{config.label}</span>
      </button>
    );
  }, [handleNextStatus]);

  const handleOpenCreateModal = useCallback((defaultDate?: string, defaultType?: 'DAILY' | 'DAILY_OTHER' | 'WEEKLY' | 'CABIN', defaultCategory?: string) => {
    const requestedType: 'DAILY' | 'DAILY_OTHER' | 'WEEKLY' | 'CABIN' = defaultType || (taskTab === 'VEHICLE' ? 'DAILY' : taskTab);
    if (!isAdmin && requestedType !== 'DAILY_OTHER') { showCustomAlert('권한 제한', '관리자만 해당 업무를 등록할 수 있습니다.'); return; }
    if (requestedType === 'DAILY_OTHER' && !currentUser?.name) { showCustomAlert('등록 제한', '로그인 사용자 정보를 확인할 수 없습니다. 다시 로그인해 주세요.'); return; }
    setSelectedPhotoPreviews(prev => { prev.forEach(url => URL.revokeObjectURL(url)); return []; });
    setSelectedPhotoFiles([]);
    setKeptExistingPhotoPaths([]);
    setRequireAllAssigneesConsent(false);
    setQrScanEnabled(false);
    statusChangeRemarksRef.current = '';
    setEditingTask(null);
    setFormData({
      title: '',
      description: '',
      start_date: defaultDate || formatDateToYYYYMMDD(new Date()),
      end_date: defaultDate || formatDateToYYYYMMDD(new Date()),
      time_slot: '오전(08:00~12:00)',
      task_type: requestedType,
      category: defaultCategory || (vessels.length > 0 ? vessels[0].name : ''),
      cargo_hold: '',
    });
    setAssignedList(requestedType === 'DAILY_OTHER' && !isAdmin && currentUser?.name ? [currentUser.name] : []);
    setDayWorkerList([]);
    setNightWorkerList([]);
    setEveningWorkerList([]);
    setCabinShiftType('2교대');
    setSingleWorkerInput('');
    setIsQuickVesselInputOpen(false);
    setQuickVesselName('');
    setIsModalOpen(true);
  }, [isAdmin, taskTab, vessels, currentUser, showCustomAlert]);

  const handleOpenTaskEdit = useCallback((task: Task) => {
    if (!canManageTask(task)) { showCustomAlert('권한 제한', '야간업무진행는 작성자 본인과 관리자만 수정할 수 있습니다.'); return; }
    setSelectedPhotoPreviews(prev => { prev.forEach(url => URL.revokeObjectURL(url)); return []; });
    setSelectedPhotoFiles([]);
    setKeptExistingPhotoPaths(task.task_type === 'DAILY' ? (task.photo_paths || []) : []);
    setRequireAllAssigneesConsent(task.require_all_assignees_consent === true);
    setQrScanEnabled(task.qr_scan_enabled === true);
    setEditingTask(task);
    setFormData({
      title: task.title,
      description: task.description || '',
      start_date: task.start_date,
      end_date: task.end_date || task.start_date,
      time_slot: task.time_slot || '업무시간',
      task_type: task.task_type || 'CABIN',
      category: task.category || (vessels.length > 0 ? vessels[0].name : ''),
      cargo_hold: task.cargo_hold || '',
    });
    setAssignedList(task.task_type === 'DAILY_OTHER' && isAdmin
      ? (task.assigned_names || []).filter(name => name.trim().toLowerCase() !== String(task.created_by_name || '').trim().toLowerCase())
      : (task.assigned_names || (task.task_type === 'DAILY_OTHER' && task.created_by_name ? [task.created_by_name] : [])));
    setDayWorkerList(task.day_workers || []);
    setNightWorkerList(task.night_workers || []);
    setEveningWorkerList(task.evening_workers || []);
    setCabinShiftType(task.shift_type === '3교대' ? '3교대' : '2교대');
    setSingleWorkerInput('');
    setIsQuickVesselInputOpen(false);
    setQuickVesselName('');
    setIsModalOpen(true);
  }, [canManageTask, vessels, showCustomAlert, isAdmin]);

  // 일일업무 인원 추가 시 같은 날짜·시간대의 기존 일일업무와 CABIN 편성을 즉시 확인합니다.
  const findDailyAssignmentConflict = useCallback((workerName: string) => {
    if (formData.task_type !== 'DAILY') return null;
    const normalizedName = workerName.trim().toLowerCase();

    for (const item of cabinDayOf(cabinMonths[formData.start_date?.slice(0, 7)], formData.start_date || '')) {
      const shift = (['day', 'night'] as const).find((key) => item[key].some((person) => person.name.trim().toLowerCase() === normalizedName));
      if (shift) return { taskTitle: `${item.ship} (근무표 CABIN ${shift === 'day' ? '주간' : '야간'})` };
    }

    for (const task of tasks) {
      if (task.id === editingTask?.id || task.status === 'COMPLETED') continue;

      if (task.task_type === 'DAILY') {
        if (task.start_date !== formData.start_date || task.time_slot !== formData.time_slot) continue;
        const alreadyAssigned = (task.assigned_names || []).some(
          name => name.trim().toLowerCase() === normalizedName
        );
        if (alreadyAssigned) return { taskTitle: task.title || '기존 일일업무' };
      }

      if (task.task_type === 'CABIN' && !coveredByRoster(task, formData.start_date)) {
        const cabinDateMatches =
          formData.start_date >= task.start_date &&
          formData.start_date <= (task.end_date || task.start_date);
        if (!cabinDateMatches) continue;

        const shift = (task.day_workers || []).some(name => name.trim().toLowerCase() === normalizedName)
          ? '주간'
          : (task.evening_workers || []).some(name => name.trim().toLowerCase() === normalizedName)
            ? 'Evening'
            : (task.night_workers || []).some(name => name.trim().toLowerCase() === normalizedName)
              ? '야간'
              : '';
        if (shift) {
          const cabinTitle = task.title || 'CABIN 업무';
          return { taskTitle: `${cabinTitle} (CABIN ${shift})` };
        }
      }
    }
    return null;
  }, [formData.task_type, formData.start_date, formData.time_slot, tasks, editingTask, cabinMonths, coveredByRoster]);

  // 등록 창에서 고른 날짜의 근무표도 미리 받아 CABIN 근무자와 겹치는지 확인합니다.
  const formMonth = isModalOpen && formData.task_type === 'DAILY' ? (formData.start_date || '').slice(0, 7) : '';
  useEffect(() => { if (formMonth) void loadCabinMonth(formMonth); }, [formMonth, loadCabinMonth]);

  const handleAddWorkerSingle = useCallback((target: 'ASSIGNED' | 'DAY' | 'EVENING' | 'NIGHT', override?: string) => {
    const names = Array.from(new Set((override ?? singleWorkerInput).split(',').map(name => name.trim()).filter(Boolean)));
    if (names.length === 0) return;

    const accepted: string[] = [];
    const conflicts: { name: string; taskTitle: string }[] = [];
    const rejected: string[] = [];

    for (const name of names) {
      const alreadyAdded = target === 'ASSIGNED' ? assignedList.some(item => item.toLowerCase() === name.toLowerCase())
        : target === 'DAY' ? dayWorkerList.some(item => item.toLowerCase() === name.toLowerCase())
        : target === 'EVENING' ? eveningWorkerList.some(item => item.toLowerCase() === name.toLowerCase())
        : nightWorkerList.some(item => item.toLowerCase() === name.toLowerCase());
      if (alreadyAdded) continue;

      if (formData.task_type === 'DAILY_OTHER' && assignedList.length + accepted.length + conflicts.length >= 3) {
        rejected.push(`${name}(최대 3명)`);
        continue;
      }

      const foundUser = appUsers.find(u => u.name?.trim().toLowerCase() === name.toLowerCase());
      if (isUserOffOnDate(foundUser, formData.start_date)) {
        rejected.push(`${name}(${restCodeOf(foundUser, formData.start_date)})`);
        continue;
      }

      const conflict = target === 'ASSIGNED' ? findDailyAssignmentConflict(name) : null;
      if (conflict) conflicts.push({ name, taskTitle: conflict.taskTitle });
      else accepted.push(name);
    }

    const addAccepted = (extraNames: string[] = []) => {
      const namesToAdd = Array.from(new Set([...accepted, ...extraNames]));
      if (target === 'ASSIGNED' && namesToAdd.length) setAssignedList(prev => Array.from(new Set([...prev, ...namesToAdd])));
      if (target === 'DAY' && namesToAdd.length) setDayWorkerList(prev => Array.from(new Set([...prev, ...namesToAdd])));
      if (target === 'EVENING' && namesToAdd.length) setEveningWorkerList(prev => Array.from(new Set([...prev, ...namesToAdd])));
      if (target === 'NIGHT' && namesToAdd.length) setNightWorkerList(prev => Array.from(new Set([...prev, ...namesToAdd])));
    };

    setSingleWorkerInput('');
    if (conflicts.length > 0) {
      const message = conflicts
  .map(item => `${item.name} : ${item.taskTitle} 업무에 이미 배정됨`)
  .join('\n\n');
      showCustomConfirm(
        '중복 배정 확인',
        `${message}\n\n동일 시간대에 배정하시겠습니까?`,
        () => addAccepted(conflicts.map(item => item.name))
      );
    } else {
      addAccepted();
    }

    if (rejected.length) {
      showCustomAlert('일부 인원 제외', `다음 인원은 추가하지 않았습니다: ${rejected.join(', ')}`);
    }
  }, [
    singleWorkerInput, assignedList, dayWorkerList, eveningWorkerList, nightWorkerList,
    appUsers, formData.task_type, formData.start_date, findDailyAssignmentConflict, isUserOffOnDate, restCodeOf,
    showCustomAlert, showCustomConfirm,
  ]);

  const handleAddPresetTeamToTask = useCallback(() => {
    const team = presetTeams.find(item => item.id === selectedPresetTeamId);
    if (!team) {
      showCustomAlert('Team 선택', '추가할 Team을 먼저 선택해주세요.');
      return;
    }
    const names = getCurrentTeamMembers(team);
    if (!names.length) {
      showCustomAlert('Team 인원 없음', `“${team.name}”에 등록된 구성원이 없습니다.`);
      return;
    }

    const accepted: string[] = [];
    const conflicts: { name: string; taskTitle: string }[] = [];
    const rejected: string[] = [];

    for (const name of names) {
      if (
        assignedList.some(existing => existing.toLowerCase() === name.toLowerCase()) ||
        accepted.some(existing => existing.toLowerCase() === name.toLowerCase()) ||
        conflicts.some(existing => existing.name.toLowerCase() === name.toLowerCase())
      ) continue;

      const foundUser = appUsers.find(user => user.name?.trim().toLowerCase() === name.toLowerCase());
      if (isUserOffOnDate(foundUser, formData.start_date)) {
        rejected.push(`${name}(${restCodeOf(foundUser, formData.start_date)})`);
        continue;
      }

      const conflict = findDailyAssignmentConflict(name);
      if (conflict) conflicts.push({ name, taskTitle: conflict.taskTitle });
      else accepted.push(name);
    }

    const addNames = (extraNames: string[] = []) => {
      const namesToAdd = Array.from(new Set([...accepted, ...extraNames]));
      if (namesToAdd.length) {
        setAssignedList(prev => Array.from(new Set([...prev, ...namesToAdd])));
        showCustomAlert('Team 추가 완료', `Team “${team.name}”의 ${namesToAdd.length}명이 추가되었습니다.`);
      } else if (!rejected.length) {
        showCustomAlert('추가할 인원 없음', '선택한 Team의 구성원은 이미 모두 추가되어 있습니다.');
      }
    };

    setSelectedPresetTeamId('');
    if (conflicts.length > 0) {
      const message = conflicts
  .map(item => `${item.name} : ${item.taskTitle} 업무에 이미 배정됨`)
  .join('\n\n');
      showCustomConfirm(
        '중복 배정 확인',
        `${message}\n\n동일 시간대에 배정하시겠습니까?`,
        () => addNames(conflicts.map(item => item.name))
      );
    } else {
      addNames();
    }

    if (rejected.length) {
      showCustomAlert('일부 인원 제외', `휴무 등으로 추가하지 않은 인원: ${rejected.join(', ')}`);
    }
  }, [
    presetTeams, selectedPresetTeamId, assignedList, appUsers,
    formData.start_date, findDailyAssignmentConflict, showCustomAlert,
    showCustomConfirm, getCurrentTeamMembers, isUserOffOnDate, restCodeOf,
  ]);

  const handleRemoveWorker = useCallback((name: string, target: 'ASSIGNED' | 'DAY' | 'EVENING' | 'NIGHT') => {
    if (target === 'ASSIGNED') setAssignedList(assignedList.filter(n => n !== name));
    if (target === 'DAY') setDayWorkerList(dayWorkerList.filter(n => n !== name));
    if (target === 'EVENING') setEveningWorkerList(eveningWorkerList.filter(n => n !== name));
    if (target === 'NIGHT') setNightWorkerList(nightWorkerList.filter(n => n !== name));
  }, [assignedList, dayWorkerList, eveningWorkerList, nightWorkerList]);

  const handleSubmitTask = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    const isDailyOther = formData.task_type === 'DAILY_OTHER';

    if (editingTask) {
      if (!canManageTask(editingTask)) {
        showCustomAlert('권한 제한', '야간업무진행는 작성자 본인과 관리자만 수정할 수 있습니다.');
        return;
      }
    } else if (!isAdmin && !isDailyOther) {
      showCustomAlert('권한 제한', '관리자 권한이 없습니다.');
      return;
    }

    if (isDailyOther && !isAdmin && !currentUser?.name) {
      showCustomAlert('등록 제한', '로그인 사용자 정보를 확인할 수 없습니다. 다시 로그인해 주세요.');
      return;
    }
    if (!formData.title.trim()) {
      showCustomAlert('입력 확인', '업무명을 입력해 주세요.');
      return;
    }
    if (isDailyOther && assignedList.length > 3) {
      showCustomAlert('인원 제한', '야간진행 인원은 최대 3명까지 등록할 수 있습니다.');
      return;
    }

    const workersToCheck = formData.task_type === 'CABIN'
      ? [...dayWorkerList, ...(cabinShiftType === '3교대' ? eveningWorkerList : []), ...nightWorkerList]
      : assignedList;

    for (const wName of workersToCheck) {
      const user = appUsers.find(item => item.name?.trim().toLowerCase() === wName.trim().toLowerCase());
      if (user && isUserOffOnDate(user, formData.start_date)) {
        showCustomAlert('업무 등록 제한', `${user.name || wName}님은 ${restCodeOf(user, formData.start_date)}입니다. 인원에서 빼거나 날짜를 바꿔 주세요.`);
        return;
      }
    }

    const payloadBase: Record<string, any> = {
      title: formData.title.trim(),
      description: formData.description.trim(),
      start_date: formData.start_date,
      task_type: formData.task_type,
      require_all_assignees_consent: requireAllAssigneesConsent,
      qr_scan_enabled: formData.task_type === 'DAILY' && qrScanEnabled,
      status: editingTask ? editingTask.status : 'PENDING',
      category: formData.category || null,
      cargo_hold: formData.cargo_hold || null,
      ...(isDailyOther && !editingTask
        ? { created_by_id: currentUser?.id || null, created_by_name: currentUser?.name || null }
        : {}),
    };

    const payload = formData.task_type === 'CABIN'
      ? {
          ...payloadBase,
          end_date: formData.end_date,
          day_workers: dayWorkerList,
          evening_workers: cabinShiftType === '3교대' ? eveningWorkerList : [],
          night_workers: nightWorkerList,
          shift_type: cabinShiftType,
          time_slot: null,
          assigned_names: null,
        }
      : {
          ...payloadBase,
          end_date: formData.start_date,
          time_slot: isDailyOther ? null : formData.time_slot.trim(),
          assigned_names: assignedList,
          day_workers: null,
          evening_workers: null,
          night_workers: null,
        };

    const saveTask = async () => {
      try {
        // CABIN과 일반 업무 payload의 유니온 타입에서 선택 속성 삭제 시
        // TypeScript 오류가 발생하지 않도록 저장용 객체를 명시적으로 확장합니다.
        const savePayload: Record<string, any> = { ...payload };
        if (editingTask?.task_type === 'DAILY_OTHER') {
          delete savePayload.created_by_id;
          delete savePayload.created_by_name;
        }

        let savedTaskId = editingTask?.id || null;
        let savedRow: any = null;
        let consentResetWarning = '';
        if (editingTask) {
          const { data, error } = await updateTask(editingTask.id, savePayload);
          if (error) throw error;
          savedRow = data;
        } else {
          const { data, error } = await insertTasks([savePayload]);
          if (error) throw error;
          if (!data[0]) throw new Error('저장된 업무를 확인할 수 없습니다.');
          savedRow = data[0];
          savedTaskId = savedRow.id;
        }

        // 업무 내용에 포함하고 '삭제'를 선택한 전달 메모는 저장에 성공한 뒤에만 지웁니다 (용량 절약).
        if (includedDeleteIdsRef.current.length > 0) {
          const { error: transferDeleteError } = await supabase.from('remark_transfers').delete().in('id', includedDeleteIdsRef.current);
          if (transferDeleteError) console.warn('전달 메모 삭제 실패:', transferDeleteError.message);
          includedDeleteIdsRef.current = [];
        }

        if (savedTaskId) {
          notifyTaskPush({
            kind: 'TASK',
            action: editingTask ? 'updated' : 'created',
            taskId: savedTaskId,
            previousNames: taskAssigneeNames(editingTask),
          });
        }

        if (
          editingTask &&
          savedTaskId &&
          (editingTask.require_all_assignees_consent === true || requireAllAssigneesConsent)
        ) {
          // 전원 동의 방식 업무를 수정하면 기존 동의는 무효화하여 다시 동의받습니다.
          const { error: resetConsentError } = await supabase.from('task_status_consents')
            .delete().eq('task_id', savedTaskId);
          if (resetConsentError) {
            consentResetWarning = `업무는 저장되었지만 기존 상태 동의 기록을 초기화하지 못했습니다: ${resetConsentError.message}`;
          } else {
            setSelectedTaskStatusConsents(prev => prev.filter(row => row.task_id !== savedTaskId));
          }
        }

        let photoSaveWarning = consentResetWarning;
        // 사진을 추가하거나 뺀 경우에만 사진 경로를 저장합니다 (변경이 없으면 추가 호출 없음).
        const removedPaths = (editingTask?.photo_paths || []).filter(path => !keptExistingPhotoPaths.includes(path));
        if (formData.task_type === 'DAILY' && savedTaskId && (selectedPhotoFiles.length > 0 || removedPaths.length > 0)) {
          const uploadedPaths: string[] = [];
          try {
            await uploadTaskPhotos('work', savedTaskId, selectedPhotoFiles, uploadedPaths);
            const nextPhotoPaths = [...keptExistingPhotoPaths, ...uploadedPaths];
            const { error: pathError } = await updateTask(savedTaskId, { photo_paths: nextPhotoPaths });
            if (pathError) throw pathError;
            if (savedRow) savedRow = { ...savedRow, photo_paths: nextPhotoPaths };

            if (removedPaths.length > 0) {
              const { error: removeError } = await removeTaskPhotos('work', removedPaths);
              if (removeError) {
                photoSaveWarning = '업무와 사진 변경은 저장됐지만, 삭제한 기존 사진 파일 일부를 Storage에서 지우지 못했습니다.';
              }
            }
          } catch (photoError) {
            if (uploadedPaths.length > 0) {
              await removeTaskPhotos('work', uploadedPaths);
            }
            photoSaveWarning = `업무는 저장되었지만 사진 저장에 실패했습니다: ${(photoError as any)?.message || '알 수 없는 오류'}`;
          }
        }

        setSelectedPhotoPreviews(prev => { prev.forEach(url => URL.revokeObjectURL(url)); return []; });
        setSelectedPhotoFiles([]);
        setKeptExistingPhotoPaths([]);
        setIsModalOpen(false);
        setSelectedTaskIds([]);
        await applySavedTasks([savedRow]);
        showCustomAlert(photoSaveWarning ? '저장 확인' : '성공', photoSaveWarning || '업무가 정상적으로 저장되었습니다.');
      } catch (err: any) {
        showCustomAlert('오류', `저장 중 오류: ${err.message}`);
      }
    };

    // 일일업무는 동일 날짜·시간대에 같은 인원이 이미 배정되어 있는지 확인합니다.
    // 수정 중인 업무와 완료된 업무는 중복 확인에서 제외합니다.
    if (formData.task_type === 'DAILY' && assignedList.length > 0) {
      const selectedNames = new Set(assignedList.map(name => name.trim().toLowerCase()));
      const conflicts: { name: string; taskTitle: string }[] = [];

      tasks.forEach(existingTask => {
        if (existingTask.id === editingTask?.id) return;
        if (existingTask.task_type !== 'DAILY' || existingTask.status === 'COMPLETED') return;
        if (existingTask.start_date !== formData.start_date || existingTask.time_slot !== formData.time_slot) return;

        (existingTask.assigned_names || []).forEach(existingName => {
          const normalizedName = existingName.trim().toLowerCase();
          if (selectedNames.has(normalizedName)) {
            conflicts.push({
              name: existingName,
              taskTitle: existingTask.title || '기존 업무',
            });
          }
        });
      });

      const uniqueConflicts = Array.from(
        new Map(conflicts.map(item => [`${item.name.toLowerCase()}|${item.taskTitle}`, item])).values()
      );

      if (uniqueConflicts.length > 0) {
        const conflictMessage = uniqueConflicts
          .map(item => `${item.name} 은(는) 이미 ${item.taskTitle} 업무에 배정되어 있습니다.`)
          .join('\n');
        showCustomConfirm(
          '중복 배정 확인',
          `${conflictMessage}\n\n동일 시간대에 배정하시겠습니까?`,
          () => { void saveTask(); }
        );
        return;
      }
    }

    await saveTask();
  }, [
    isAdmin, canManageTask, currentUser, formData, editingTask, isUserOffOnDate, restCodeOf,
    dayWorkerList, eveningWorkerList, nightWorkerList, cabinShiftType,
    assignedList, appUsers, tasks, applySavedTasks, showCustomAlert, showCustomConfirm, selectedPhotoFiles, keptExistingPhotoPaths, requireAllAssigneesConsent, qrScanEnabled,
  ]);

  const handleFinalizeDailyTask = useCallback((task: Task) => {
    if (!isAdmin) {
      showCustomAlert('권한 제한', '관리자만 관리자 확인 처리할 수 있습니다.');
      return;
    }
    if (
      (task.task_type !== 'DAILY' && task.task_type !== 'DAILY_OTHER') ||
      task.status !== 'COMPLETED' ||
      task.completion_pending_review !== true
    ) return;

    showCustomConfirm(
      '업무 관리자 확인',
      '업무 내용을 확인하셨습니까? 관리자 확인 처리하면 완료이력에 기록됩니다.',
      async () => {
        try {
          const { data: finalizedRow, weeklyIds, error } = await updateTask(task.id, {
            status: 'COMPLETED',
            completion_pending_review: false,
            completed_by_id: currentUser?.id || null,
            completed_by_name: currentUser?.name || null,
            completed_at: new Date().toISOString(),
            // 👇 [여기 추가] 관리자 최종 확인 시 보안을 위해 GPS 좌표 기록 삭제
            latitude: null,
            longitude: null,
            qr_scanned_at: null,
            qr_scanned_by: null,
          }, { ifPendingReview: true, weekly: true });
          if (error) throw error;
          let savedRow: any = finalizedRow;
          if (finalizedRow) {
            applyWeeklySync(weeklyIds, {
              status: 'COMPLETED',
              completed_by_id: finalizedRow.completed_by_id ?? currentUser?.id ?? null,
              completed_by_name: finalizedRow.completed_by_name ?? currentUser?.name ?? null,
              completed_at: finalizedRow.completed_at ?? new Date().toISOString(),
            });
          }

          // 관리자 최종 확인 시 직원별 QR 좌표 기록도 DB에서 삭제합니다.
          const { error: qrRecordDeleteError } = await supabase.from('task_qr_scan_records')
            .delete().eq('task_id', task.id);
          const qrRecordDeleteFailed = !!qrRecordDeleteError;
          if (qrRecordDeleteError) {
            console.error('관리자 최종 확인 후 직원별 QR 좌표 기록 삭제 실패:', task.id, qrRecordDeleteError.message);
          }

          let photoDeleteFailed = false;
          if (task.task_type === 'DAILY' && (task.photo_paths || []).length > 0) {
            const { error: photoDeleteError } = await removeTaskPhotos('work', task.photo_paths || []);
            if (photoDeleteError) {
              photoDeleteFailed = true;
              console.warn('관리자 최종 확인 후 업무 사진 삭제 실패:', task.id, photoDeleteError.message);
            } else {
              const { error: clearPathError } = await updateTask(task.id, { photo_paths: [] });
              if (clearPathError) {
                photoDeleteFailed = true;
                console.warn('업무 사진 경로 정리 실패:', task.id, clearPathError.message);
              } else if (savedRow) {
                savedRow = { ...savedRow, photo_paths: [] };
              }
            }
          }

          let safetyCleanupFailed = false;
          const { data: safetyRows, error: safetyReadError } = await supabase
            .from('task_safety_confirmations')
            .select('id, photo_paths')
            .eq('task_id', task.id);
          if (safetyReadError) {
            safetyCleanupFailed = true;
            console.warn('관리자 최종 확인 후 안전 확인 내역 조회 실패:', task.id, safetyReadError.message);
          } else if (safetyRows && safetyRows.length > 0) {
            const safetyPhotoPaths = safetyRows.flatMap((row: any) => Array.isArray(row.photo_paths) ? row.photo_paths : []);
            if (safetyPhotoPaths.length > 0) {
              const { error: safetyPhotoDeleteError } = await removeTaskPhotos('safety', safetyPhotoPaths);
              if (safetyPhotoDeleteError) {
                safetyCleanupFailed = true;
                console.warn('관리자 최종 확인 후 안전 확인 사진 삭제 실패:', task.id, safetyPhotoDeleteError.message);
              }
            }
            const { error: safetyRowsDeleteError } = await supabase
              .from('task_safety_confirmations')
              .delete()
              .eq('task_id', task.id);
            if (safetyRowsDeleteError) {
              safetyCleanupFailed = true;
              console.warn('관리자 최종 확인 후 안전 확인 기록 삭제 실패:', task.id, safetyRowsDeleteError.message);
            } else {
              setTaskSafetyConfirmations(prev => prev.filter(row => row.task_id !== task.id));
            }
          }

          setSelectedTaskIds([]);
          await applySavedTasks([savedRow]);
          showCustomAlert(
            '완료',
            photoDeleteFailed || safetyCleanupFailed || qrRecordDeleteFailed
              ? `관리자 최종 확인은 완료되었습니다. ${qrRecordDeleteFailed ? '직원별 QR 기록 삭제에 실패했습니다. ' : ''}${photoDeleteFailed ? '일부 업무 사진 정리에 실패했습니다. ' : ''}${safetyCleanupFailed ? '일부 안전 확인 기록 정리에 실패했습니다. ' : ''}Supabase 삭제 권한 또는 저장 상태를 확인해 주세요.`
              : '관리자 최종 확인이 완료되었습니다. 업무 및 직원별 QR 기록, 안전 확인 항목과 사진이 정리되었습니다.'
          );
        } catch (err: any) {
          showCustomAlert('오류', `관리자 확인 처리 실패: ${err.message}`);
        }
      }
    );
  }, [isAdmin, currentUser, showCustomAlert, showCustomConfirm, applySavedTasks, applyWeeklySync]);

  const handleDeleteTask = useCallback(async (id: string) => {
    const targetTask = tasks.find((task) => task.id === id);
    if (!targetTask || !canManageTask(targetTask)) { showCustomAlert('권한 제한', '야간업무진행는 작성자 본인과 관리자만 삭제할 수 있습니다.'); return; }
    const hasRemarks = Boolean((targetTask.remarks || '').trim());
    showCustomConfirm(
      '업무 삭제',
      `해당 항목을 정말로 삭제하시겠습니까?${hasRemarks ? '\n\n※ 이 업무에는 작성된 비고가 있습니다.' : ''}\n\n삭제한 업무는 휴지통에서 ${TRASH_KEEP_DAYS}일 동안 복원할 수 있습니다.`,
      async () => {
      const { data: deletedRows, error } = await deleteTasks([id]);
      if (!error) {
        if (isAdmin && deletedRows?.length) {
          notifyTaskPush({ kind: 'TASK_DELETED', taskId: targetTask.id, title: targetTask.title, date: targetTask.start_date, timeSlot: targetTask.time_slot, names: taskAssigneeNames(targetTask) });
        }
        setSelectedTaskIds((prev) => prev.filter((selectedId) => selectedId !== id));
        void applyDeletedTasks(deletedRows, 1);
        showCustomAlert('삭제 완료', '삭제되었습니다. 휴지통에서 복원할 수 있습니다.');
      } else {
        showCustomAlert('오류', `삭제 실패: ${error.message}`);
      }
    });
  }, [tasks, canManageTask, showCustomConfirm, applyDeletedTasks, showCustomAlert, isAdmin, currentUser]);

  const handleImportWeeklyToDaily = useCallback(async () => {
    if (!isAdmin) {
      showCustomAlert('권한 제한', '관리자만 주간업무를 일일업무로 불러올 수 있습니다.');
      return;
    }
    if (selectedWeeklyIdsToImport.length === 0) {
      showCustomAlert('선택 확인', '불러올 주간업무를 선택해 주세요.');
      return;
    }
    try {
      const targetWeeklyTasks = tasks.filter(t => selectedWeeklyIdsToImport.includes(t.id));
      const newDailyInserts = targetWeeklyTasks.map(wt => ({
        title: wt.title,
        description: wt.description || '',
        start_date: importTargetDate,
        end_date: importTargetDate,
        time_slot: wt.time_slot || '오전(08:00~12:00)',
        task_type: 'DAILY',
        status: 'PENDING',
        assigned_names: wt.assigned_names || [],
        category: wt.category || null,
        cargo_hold: wt.cargo_hold || null,
      }));

      const { data: insertedRows, error } = await insertTasks(newDailyInserts);
      if (error) throw error;
      setIsWeeklyImportModalOpen(false);
      setSelectedWeeklyIdsToImport([]);
      setTaskTab('DAILY');
      setDailySubTab('ACTIVE');
      void applySavedTasks(insertedRows, newDailyInserts.length);
      showCustomAlert('성공', `${importTargetDate} 일자로 선택한 주간업무가 일일업무로 등록되었습니다.`);
    } catch (err: any) {
      showCustomAlert('오류', `불러오기 실패: ${err.message}`);
    }
  }, [isAdmin, selectedWeeklyIdsToImport, tasks, importTargetDate, applySavedTasks, showCustomAlert]);

  const handleExportDailyHistoryExcel = useCallback(async () => {
    if (!isAdmin) { showCustomAlert('권한 제한', '관리자만 엑셀 다운로드를 할 수 있습니다.'); return; }
    const historyTasks = tasks.filter((task) => (task.task_type === 'DAILY' || task.task_type === 'DAILY_OTHER') && task.status === 'COMPLETED' && task.completion_pending_review !== true);
    const selectedHistory = historyTasks.filter((task) => selectedTaskIds.includes(task.id));
    const exportTasks = selectedHistory.length > 0 ? selectedHistory : historyTasks;
    if (exportTasks.length === 0) { showCustomAlert('내보내기', '출력할 완료 이력이 없습니다.'); return; }

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('일일업무 완료이력');
    worksheet.columns = [
      { header: '일자', key: 'date', width: 15 },
      { header: '호선', key: 'vessel', width: 15 },
      { header: '화물창', key: 'cargo_hold', width: 12 },
      { header: '업무명', key: 'title', width: 28 },
      { header: '시간대', key: 'time_slot', width: 20 },
      { header: '인원', key: 'names', width: 25 },
      { header: '완료 비고란', key: 'remarks', width: 35 },
    ];
    worksheet.mergeCells('A1:G1');
    const titleCell = worksheet.getCell('A1');
    titleCell.value = '일일업무 완료이력';
    titleCell.font = { name: 'HY헤드라인 M', size: 24, bold: true };
    titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
    worksheet.getRow(1).height = 42;
    worksheet.addRow([]);
    worksheet.addRow(worksheet.columns.map((column) => String(column.header || '')));
    worksheet.addRows(exportTasks.map((task) => ({
      date: task.start_date || '',
      vessel: task.category || '',
      cargo_hold: task.cargo_hold || '',
      title: task.title || '',
      time_slot: task.time_slot || '',
      names: (task.assigned_names || []).join(', '),
      remarks: task.remarks || '',
    })));
    worksheet.views = [{ state: 'frozen', ySplit: 3 }];
    worksheet.getRow(3).height = 28;
    worksheet.getRow(3).eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF243B5A' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    });
    worksheet.eachRow((row, rowNumber) => {
      if (rowNumber <= 3) return;
      row.eachCell((cell) => {
        cell.font = { ...(cell.font || {}), size: 9 };
        cell.alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
      });
    });
    worksheet.columns.forEach((column) => {
      let maxLength = String(column.header || '').length;
      column.eachCell?.({ includeEmpty: true }, (cell: any) => {
        const text = String(cell.value ?? '');
        maxLength = Math.max(maxLength, ...text.split('\\n').map(part => part.length));
      });
      column.width = Math.min(60, Math.max(10, maxLength + 2));
    });
    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `일일업무_완료이력_${new Date().toISOString().slice(0, 10)}.xlsx`;
    anchor.click();
    URL.revokeObjectURL(url);
    showCustomAlert('엑셀 다운로드', '완료 이력을 엑셀로 내보냈습니다.');
  }, [isAdmin, tasks, selectedTaskIds, showCustomAlert]);

  const handleExportWeeklyExcel = useCallback(async (showMessage = true) => {
    if (!isAdmin) { showCustomAlert('권한 제한', '관리자만 엑셀 다운로드를 할 수 있습니다.'); return; }
    const [yearStr, monthStr] = selectedExportMonth.split('-');
    const year = parseInt(yearStr, 10);
    const month = parseInt(monthStr, 10);
    const firstDayOfMonth = new Date(year, month - 1, 1);
    const lastDayOfMonth = new Date(year, month, 0);
    // 선택한 달이 아직 불러오지 않은 기간이면 먼저 해당 기간을 조회
    const exportSourceTasks = await loadOlderTasks(`${yearStr}-${monthStr}-01`);
    const monthlyWeeklyTasks = exportSourceTasks.filter((task) => {
      if (task.task_type !== 'WEEKLY') return false;
      const date = new Date(`${task.start_date}T00:00:00`);
      return date.getFullYear() === year && date.getMonth() + 1 === month;
    });

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet(`${month}월 업무 달력`);
    worksheet.columns = Array.from({ length: 7 }, () => ({ width: 25 }));
    worksheet.mergeCells('A1:G1');
    const titleCell = worksheet.getCell('A1');
    titleCell.value = `${year}년 ${month}월 업무 달력`;
    titleCell.font = { name: 'HY헤드라인M', size: 20, bold: false };
    titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
    worksheet.getRow(1).height = 36;

    const weekdayNames = ['월요일', '화요일', '수요일', '목요일', '금요일', '토요일', '일요일'];
    const weekdayRow = worksheet.addRow(weekdayNames);
    weekdayRow.height = 17.25;
    weekdayRow.eachCell((cell, colNumber) => {
      cell.font = { bold: true, color: { argb: colNumber === 6 ? 'FF2563EB' : colNumber === 7 ? 'FFDC2626' : 'FF1F2937' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
      cell.alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
    });

    const firstMonday = getMonday(firstDayOfMonth);
    const lastCalendarDay = new Date(lastDayOfMonth);
    const calendarEnd = getMonday(lastCalendarDay);
    calendarEnd.setDate(calendarEnd.getDate() + 6);
    let cursor = new Date(firstMonday);

    while (cursor <= calendarEnd) {
      const dateRow = worksheet.addRow([]);
      const taskRow = worksheet.addRow([]);
      dateRow.height = 23.25;
      for (let dayIndex = 0; dayIndex < 7; dayIndex++) {
        const day = new Date(cursor);
        day.setDate(cursor.getDate() + dayIndex);
        const col = dayIndex + 1;
        const inMonth = day.getMonth() + 1 === month;
        const dateCell = dateRow.getCell(col);
        dateCell.value = inMonth ? `${day.getDate()}일` : `(${day.getDate()}일)`;
        dateCell.font = { bold: true, color: { argb: dayIndex === 5 ? 'FF1D4ED8' : dayIndex === 6 ? 'FFDC2626' : inMonth ? 'FF1F2937' : 'FF9CA3AF' } };
        dateCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDBEAFE' } };
        dateCell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
        
        const dateStr = formatDateToYYYYMMDD(day);
        const dayTasks = inMonth ? monthlyWeeklyTasks.filter((task) => task.start_date === dateStr) : [];
        const lines = dayTasks.map((task, index) => {
          const vesselInfo = task.category ? `[${task.category}${task.cargo_hold ? `/${task.cargo_hold}` : ''}] ` : '';
          const names = task.assigned_names?.length ? ` (${task.assigned_names.join(', ')})` : '';
          return `${index + 1}. ${vesselInfo}${task.title}${names}`;
        });
        const taskCell = taskRow.getCell(col);
        taskCell.value = lines.join('\n');
      }
      cursor.setDate(cursor.getDate() + 7);
    }
    worksheet.eachRow((row, rowNumber) => {
      // 날짜 행은 연한 파란색 채우기를 유지하고, 업무 내용 행은 9pt/위쪽·왼쪽 정렬로 적용
      if (rowNumber <= 2 || rowNumber % 2 !== 0) return;
      row.eachCell((cell) => {
        if (cell.value !== null && cell.value !== undefined && String(cell.value).trim() !== '') {
          cell.font = { ...(cell.font || {}), size: 9 };
          cell.alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
        }
      });
    });
    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `주간업무_달력_${year}_${month}월.xlsx`;
    anchor.click();
    URL.revokeObjectURL(url);
    if (showMessage) showCustomAlert('엑셀 다운로드', `${year}년 ${month}월 업무 달력이 엑셀 파일로 추출되었습니다.`);
  }, [isAdmin, selectedExportMonth, tasks, showCustomAlert, loadOlderTasks]);

  const handleRequestMonthlyWeeklyDelete = useCallback(() => {
    if (!isAdmin) { showCustomAlert('권한 제한', '관리자만 업무를 삭제할 수 있습니다.'); return; }
    if (!/^\d{4}-\d{2}$/.test(selectedExportMonth)) {
      showCustomAlert('월 선택', '삭제할 월을 먼저 선택해 주세요.');
      return;
    }
    const [year, month] = selectedExportMonth.split('-').map(Number);
    setCustomAlert({
      open: true,
      title: '월간 주간업무 삭제',
      message: `${month}월의 업무를 삭제 하시겠습니까? 월간 업무를 내려받기 하신후 삭제 권장합니다.`,
      type: 'monthlyDelete',
      onDownload: () => { void handleExportWeeklyExcel(false); },
      onConfirm: async () => {
        try {
          const { error } = await deleteWeeklyTasksOfMonth(selectedExportMonth);
          if (error) throw error;
          setSelectedTaskIds([]);
          await fetchTasks();
          showCustomAlert('삭제 완료', `${year}년 ${month}월 주간업무가 삭제되었습니다.`);
        } catch (err: any) {
          showCustomAlert('오류', `월간 업무 삭제 실패: ${err.message}`);
        }
      }
    });
  }, [isAdmin, selectedExportMonth, showCustomAlert, handleExportWeeklyExcel, fetchTasks]);

  const weekDays = useMemo(() => {
    return Array.from({ length: 7 }, (_, i) => {
      const day = new Date(currentWeekMonday);
      day.setDate(currentWeekMonday.getDate() + i);
      const dateStr = formatDateToYYYYMMDD(day);
      const dayNames = ['월', '화', '수', '목', '금', '토', '일'];
      return {
        label: `${dayNames[i]}요일`,
        dateStr: dateStr,
        displayDate: `${day.getMonth() + 1}/${day.getDate()}`,
        isToday: dateStr === formatDateToYYYYMMDD(new Date()),
      };
    });
  }, [currentWeekMonday]);

  // 주간업무 화면에서 아직 불러오지 않은 지난 주로 이동하면 그 주 업무만 추가로 조회
  useEffect(() => {
    if (taskTab !== 'WEEKLY') return;
    const mondayKey = formatDateToYYYYMMDD(currentWeekMonday);
    if (mondayKey < tasksLoadedFromRef.current) void loadOlderTasks(mondayKey);
  }, [taskTab, currentWeekMonday, loadOlderTasks]);

  const changeWeek = useCallback((direction: 'prev' | 'next') => {
    const newMonday = new Date(currentWeekMonday);
    newMonday.setDate(currentWeekMonday.getDate() + (direction === 'next' ? 7 : -7));
    setCurrentWeekMonday(newMonday);
    setSelectedTaskIds([]);
  }, [currentWeekMonday]);

  const startWeekJumpLongPress = useCallback(() => {
    weekLongPressTriggeredRef.current = false;
    if (weekLongPressTimerRef.current) clearTimeout(weekLongPressTimerRef.current);
    weekLongPressTimerRef.current = setTimeout(() => {
      weekLongPressTriggeredRef.current = true;
      setIsWeekJumpOpen(true);
    }, 2000);
  }, []);
  const handleWeekArrowClick = useCallback((direction: 'prev' | 'next') => {
    if (weekLongPressTriggeredRef.current) {
      weekLongPressTriggeredRef.current = false;
      return;
    }
    changeWeek(direction);
  }, [changeWeek]);
  const cancelWeekJumpLongPress = useCallback(() => {
    if (weekLongPressTimerRef.current) {
      clearTimeout(weekLongPressTimerRef.current);
      weekLongPressTimerRef.current = null;
    }
  }, []);
  useEffect(() => () => {
    if (weekLongPressTimerRef.current) clearTimeout(weekLongPressTimerRef.current);
  }, []);

  const availableWeekStarts = useMemo(() => {
    const starts = new Map<string, Date>();
    tasks.filter(task => task.task_type === 'WEEKLY' && task.start_date).forEach(task => {
      const monday = getMonday(new Date(`${task.start_date}T00:00:00`));
      starts.set(formatDateToYYYYMMDD(monday), monday);
    });
    starts.set(formatDateToYYYYMMDD(getMonday(new Date())), getMonday(new Date()));
    starts.set(formatDateToYYYYMMDD(currentWeekMonday), new Date(currentWeekMonday));
    return Array.from(starts.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [tasks, currentWeekMonday]);

  const filteredTasks = useMemo(() => {
    const list = tasks.filter((t) => {
      if (taskTab === 'DAILY') {
        const isDailyType = t.task_type === 'DAILY' || t.task_type === 'DAILY_OTHER';
        if (!isDailyType) return false;
        if (dailySubTab === 'ACTIVE') {
          if (!(t.task_type === 'DAILY' && (t.status !== 'COMPLETED' || t.completion_pending_review === true))) return false;
          const todayDate = new Date();
          const today = formatDateToYYYYMMDD(todayDate);
          const tomorrowDate = new Date(todayDate);
          tomorrowDate.setDate(tomorrowDate.getDate() + 1);
          const tomorrow = formatDateToYYYYMMDD(tomorrowDate);
          if (!t.start_date || t.start_date < today) return false;
          if (tableFilterDate === 'ALL' && t.start_date > tomorrow) return false;
        } else if (dailySubTab === 'OTHER') {
          if (!(t.task_type === 'DAILY_OTHER' && (t.status !== 'COMPLETED' || t.completion_pending_review === true))) return false;
          const todayDate = new Date();
          const today = formatDateToYYYYMMDD(todayDate);
          const tomorrowDate = new Date(todayDate);
          tomorrowDate.setDate(tomorrowDate.getDate() + 1);
          const tomorrow = formatDateToYYYYMMDD(tomorrowDate);
          if (t.completion_pending_review !== true) {
            if (!t.start_date || t.start_date < today) return false;
            if (tableFilterDate === 'ALL' && t.start_date > tomorrow) return false;
          }
        } else if (dailySubTab === 'HISTORY') {
          if (!(t.status === 'COMPLETED' && t.completion_pending_review !== true)) return false;
        }
      } else if (taskTab === 'WEEKLY') {
        if ((t.task_type || 'CABIN') !== taskTab) return false;
        const weekStart = formatDateToYYYYMMDD(currentWeekMonday);
        const weekEndDate = new Date(currentWeekMonday);
        weekEndDate.setDate(weekEndDate.getDate() + 6);
        const weekEnd = formatDateToYYYYMMDD(weekEndDate);
        if (t.start_date < weekStart || t.start_date > weekEnd) return false;
      } else if (taskTab === 'CABIN') {
        if ((t.task_type || 'CABIN') !== taskTab) return false;
        if (cabinSubTab !== 'ALL' && t.category !== cabinSubTab) return false;
        if (cabinStatusSubTab === 'ACTIVE' && (t.status === 'COMPLETED' || coveredByRoster(t, cabinDate))) return false;
        if (cabinStatusSubTab === 'HISTORY' && t.status !== 'COMPLETED') return false;
      }

      if (tableFilterVessel !== 'ALL' && t.category !== tableFilterVessel) return false;
      if (tableFilterCargoHold !== 'ALL' && t.cargo_hold !== tableFilterCargoHold) return false;
      if (!(taskTab === 'DAILY' && dailySubTab === 'HISTORY') && tableFilterDate !== 'ALL' && t.start_date !== tableFilterDate) return false;
      if (tableFilterTimeSlot !== 'ALL') {
        const shortSlot = formatShortTimeSlot(t.time_slot);
        if (shortSlot !== tableFilterTimeSlot) return false;
      }
      if (tableFilterStatus !== 'ALL' && t.status !== tableFilterStatus) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const matchVessel = (t.category || '').toLowerCase().includes(q);
        const matchHold = (t.cargo_hold || '').toLowerCase().includes(q);
        const matchDate = (t.start_date || '').toLowerCase().includes(q);
        const matchTime = (t.time_slot || '').toLowerCase().includes(q);
        const matchTitle = (t.title || '').toLowerCase().includes(q);
        const matchWorkers = (t.assigned_names || []).some(n => n.toLowerCase().includes(q));
        if (!matchVessel && !matchHold && !matchDate && !matchTime && !matchTitle && !matchWorkers) return false;
      }

      return true;
    });

    const getTimeSlotOrder = (slot?: string) => {
      if (!slot) return 3;
      if (slot.includes('오전')) return 1;
      if (slot.includes('오후')) return 2;
      if (slot.includes('야간')) return 3;
      if (slot.includes('종일')) return 4;
      return 5;
    };

    if (taskTab === 'DAILY' && dailySubTab === 'HISTORY') {
      return [...list].sort((a, b) => (b.start_date || '').localeCompare(a.start_date || '') || (b.completed_at || '').localeCompare(a.completed_at || ''));
    }

    return [...list].sort((a, b) => {
      if (taskTab === 'DAILY') {
        const dateCompare = (a.start_date || '').localeCompare(b.start_date || '');
        if (dateCompare !== 0) return dateCompare;
      }
      const orderA = getTimeSlotOrder(a.time_slot);
      const orderB = getTimeSlotOrder(b.time_slot);
      if (orderA !== orderB) return orderA - orderB;
      return (a.start_date || '').localeCompare(b.start_date || '');
    });
  }, [tasks, taskTab, dailySubTab, cabinSubTab, cabinStatusSubTab, cabinDate, coveredByRoster, currentWeekMonday, tableFilterVessel, tableFilterCargoHold, tableFilterDate, tableFilterTimeSlot, tableFilterStatus, searchQuery]);

  const toggleTaskSelection = useCallback((id: string, checked: boolean) => {
    setSelectedTaskIds((prev) => checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((item) => item !== id));
  }, []);

  const handleSelectAllVisible = useCallback((checked: boolean) => {
    setSelectedTaskIds((prev) => {
      const visibleIds = filteredTasks.map((task) => task.id);
      if (!checked) return prev.filter((id) => !visibleIds.includes(id));
      return Array.from(new Set([...prev, ...visibleIds]));
    });
  }, [filteredTasks]);

  const handleBulkDeleteTasks = useCallback(() => {
    if (!isAdmin) { showCustomAlert('권한 제한', '관리자만 업무를 삭제할 수 있습니다.'); return; }
    const ids = selectedTaskIds.filter((id) => filteredTasks.some((task) => task.id === id));
    if (ids.length === 0) { showCustomAlert('선택 항목 없음', '삭제할 업무를 먼저 선택해 주세요.'); return; }
    showCustomConfirm('일괄 삭제', `선택한 ${ids.length}개 업무를 삭제하시겠습니까?\n\n삭제한 업무는 휴지통에서 ${TRASH_KEEP_DAYS}일 동안 복원할 수 있습니다.`, async () => {
      const { data: deletedRows, error } = await deleteTasks(ids);
      if (error) {
        showCustomAlert('오류', `일괄 삭제 실패: ${error.message}`);
        return;
      }
      setSelectedTaskIds((prev) => prev.filter((id) => !ids.includes(id)));
      const deletedIdSet = new Set((deletedRows || []).map((row: { id: string }) => row.id));
      filteredTasks
        .filter((task) => deletedIdSet.has(task.id) && taskAssigneeNames(task).length > 0)
        .slice(0, 20)
        .forEach((task) => notifyTaskPush({ kind: 'TASK_DELETED', taskId: task.id, title: task.title, date: task.start_date, timeSlot: task.time_slot, names: taskAssigneeNames(task) }));
      await applyDeletedTasks(deletedRows, ids.length);
      showCustomAlert(
        '삭제 완료',
        `선택한 ${ids.length}개 업무가 삭제되었습니다. 휴지통에서 복원할 수 있습니다.`
      );
    });
  }, [isAdmin, selectedTaskIds, filteredTasks, showCustomAlert, showCustomConfirm, applyDeletedTasks, currentUser]);

  // ── 업무명/화물창 칩: DB(task_chip_options)에 저장된 목록 (없으면 기본값) ──
  type ChipKind = 'cargo_hold' | 'title' | 'cabin_title' | 'hidden_recent';
  type ChipRow = { id: string; kind: ChipKind; label: string; sort_order: number };
  const CHIP_SEED = '__seeded__';
  const [chipRows, setChipRows] = useState<ChipRow[]>([]);
  const [chipsLoaded, setChipsLoaded] = useState(false);
  const [chipTableReady, setChipTableReady] = useState(false);
  const [chipTableError, setChipTableError] = useState('');

  useEffect(() => {
    if (!isModalOpen || chipsLoaded) return;
    (async () => {
      try {
        const { data, error } = await supabase.from('task_chip_options').select('id, kind, label, sort_order').order('sort_order', { ascending: true });
        if (error) throw error;
        setChipRows((data || []) as ChipRow[]);
        setChipTableReady(true);
      } catch (error: any) {
        setChipTableReady(false); // 테이블이 없으면 기본값만 사용
        setChipTableError(String(error?.message || error?.code || ''));
      } finally {
        setChipsLoaded(true);
      }
    })();
  }, [isModalOpen, chipsLoaded]);

  const chipList = (kind: ChipKind, defaults: string[]) => {
    const rows = chipRows.filter(r => r.kind === kind);
    if (rows.length === 0) return defaults;
    return rows.filter(r => r.label !== CHIP_SEED).sort((a, b) => a.sort_order - b.sort_order).map(r => r.label);
  };
  // 테이블을 나중에 만든 경우에도 새로고침 없이 다시 확인해 봅니다. 실패하면 실제 오류 내용을 보여줍니다.
  const ensureChipTable = async (): Promise<boolean> => {
    if (chipTableReady) return true;
    try {
      const { data, error } = await supabase.from('task_chip_options').select('id, kind, label, sort_order').order('sort_order', { ascending: true });
      if (error) throw error;
      setChipRows((data || []) as ChipRow[]);
      setChipTableReady(true);
      setChipTableError('');
      return true;
    } catch (error: any) {
      const detail = String(error?.message || error?.code || chipTableError || '알 수 없는 오류');
      setChipTableError(detail);
      showCustomAlert('칩 저장 불가', `task_chip_options 테이블을 사용할 수 없습니다.\n\n오류: ${detail}\n\nSQL 실행 후에도 같은 오류면 SQL 마지막 줄(스키마 새로고침)을 실행해 주세요.`);
      return false;
    }
  };

  const addChip = async (kind: ChipKind, defaults: string[], raw: string) => {
    const label = raw.trim();
    if (!label) return;
    if (!(await ensureChipTable())) return;
    if (chipList(kind, defaults).includes(label)) return;
    const kindRows = chipRows.filter(r => r.kind === kind);
    const seeds = kindRows.length === 0 ? [CHIP_SEED, ...defaults] : [];
    const startOrder = kindRows.reduce((max, r) => Math.max(max, r.sort_order), -1) + 1;
    const payload = [...seeds, label].map((l, i) => ({ kind, label: l, sort_order: startOrder + i }));
    const { data, error } = await supabase.from('task_chip_options').insert(payload).select('id, kind, label, sort_order');
    if (error) { showCustomAlert('칩 저장 오류', error.message); return; }
    setChipRows(prev => [...prev, ...((data || []) as ChipRow[])]);
  };

  const removeChip = async (kind: ChipKind, defaults: string[], label: string) => {
    if (!(await ensureChipTable())) return;
    const kindRows = chipRows.filter(r => r.kind === kind);
    if (kindRows.length === 0) {
      // 처음 편집하는 경우: 기본 목록에서 해당 칩만 뺀 채로 저장
      const payload = [CHIP_SEED, ...defaults.filter(d => d !== label)].map((l, i) => ({ kind, label: l, sort_order: i }));
      const { data, error } = await supabase.from('task_chip_options').insert(payload).select('id, kind, label, sort_order');
      if (error) { showCustomAlert('칩 저장 오류', error.message); return; }
      setChipRows(prev => [...prev, ...((data || []) as ChipRow[])]);
      return;
    }
    const target = kindRows.find(r => r.label === label);
    if (!target) return;
    const { error } = await supabase.from('task_chip_options').delete().eq('id', target.id);
    if (error) { showCustomAlert('칩 삭제 오류', error.message); return; }
    setChipRows(prev => prev.filter(r => r.id !== target.id));
  };

  const titleKind: ChipKind = formData.task_type === 'CABIN' ? 'cabin_title' : 'title';
  const titleDefaults = formData.task_type === 'CABIN' ? DEFAULT_CABIN_TITLES : DEFAULT_TASK_TITLES;
  const titleChipOptions = useMemo(() => chipList(titleKind, titleDefaults), [chipRows, titleKind]); // eslint-disable-line react-hooks/exhaustive-deps
  const cargoHoldChipOptions = useMemo(() => chipList('cargo_hold', DEFAULT_CARGO_HOLDS), [chipRows]); // eslint-disable-line react-hooks/exhaustive-deps

  // 숨긴 최근 업무(복사 목록에서 뺀 것)
  const hiddenRecentKeys = useMemo(() => new Set(chipRows.filter(r => r.kind === 'hidden_recent').map(r => r.label)), [chipRows]);
  const templateKey = (t: Task) => `${t.title.trim()}|${t.category || ''}|${t.cargo_hold || ''}`;
  const [editRecent, setEditRecent] = useState(false);
  const hideRecent = async (t: Task) => {
    if (!(await ensureChipTable())) return;
    const { data, error } = await supabase.from('task_chip_options').insert({ kind: 'hidden_recent', label: templateKey(t), sort_order: 0 }).select('id, kind, label, sort_order');
    if (error) { showCustomAlert('저장 오류', error.message); return; }
    setChipRows(prev => [...prev, ...((data || []) as ChipRow[])]);
  };
  const restoreRecent = async () => {
    const { error } = await supabase.from('task_chip_options').delete().eq('kind', 'hidden_recent');
    if (error) { showCustomAlert('복원 오류', error.message); return; }
    setChipRows(prev => prev.filter(r => r.kind !== 'hidden_recent'));
  };

  // ── 최근 업무 불러오기 (복사) ──
  const [copyWithWorkers, setCopyWithWorkers] = useState(false);
  const recentTemplates = useMemo(() => {
    if (editingTask || formData.task_type === 'DAILY_OTHER') return [] as Task[];
    const seen = new Set<string>();
    return tasks
      .filter(t => t.task_type === formData.task_type && (t.title || '').trim())
      .sort((a, b) => String(b.start_date).localeCompare(String(a.start_date)) || String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .filter(t => {
        const key = `${t.title.trim()}|${t.category || ''}|${t.cargo_hold || ''}`;
        if (hiddenRecentKeys.has(key) || seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 10);
  }, [tasks, formData.task_type, editingTask, hiddenRecentKeys]);

  const shiftDateString = (base: string, days: number) => {
    const d = new Date(`${base}T00:00:00`);
    d.setDate(d.getDate() + days);
    return formatDateToYYYYMMDD(d);
  };

  const applyTemplate = (template: Task) => {
    setFormData(prev => {
      const durationDays = Math.max(0, Math.round((new Date(`${template.end_date || template.start_date}T00:00:00`).getTime() - new Date(`${template.start_date}T00:00:00`).getTime()) / 86400000));
      return {
        ...prev,
        title: template.title,
        description: template.description || '',
        category: template.category || prev.category,
        cargo_hold: template.cargo_hold || '',
        time_slot: template.time_slot || prev.time_slot,
        end_date: prev.task_type === 'CABIN' ? shiftDateString(prev.start_date, durationDays) : prev.start_date,
      };
    });
    if (template.task_type === 'CABIN') setCabinShiftType(template.shift_type === '3교대' ? '3교대' : '2교대');
    if (copyWithWorkers) {
      setAssignedList(template.assigned_names || []);
      setDayWorkerList(template.day_workers || []);
      setNightWorkerList(template.night_workers || []);
      setEveningWorkerList(template.evening_workers || []);
    }
  };

  // ── 직원용: 내 지난 업무 (완료된 본인 업무, 3일 전까지) 비고 수정 ──
  const PAST_TASK_DAYS = 3;
  const [pastRemarkEdit, setPastRemarkEdit] = useState<{ task: Task; text: string } | null>(null);
  const [pastRemarkSaving, setPastRemarkSaving] = useState(false);
  const myPastTasks = useMemo(() => {
    if (isAdmin) return [] as Task[];
    const me = String(currentUser?.name || '').trim().toLowerCase();
    if (!me) return [] as Task[];
    const cutoff = shiftDateString(formatDateToYYYYMMDD(new Date()), -PAST_TASK_DAYS);
    const includesMe = (list?: string[]) => (list || []).some(name => name.trim().toLowerCase() === me);
    const doneDate = (t: Task) => (t.completed_at ? formatDateToYYYYMMDD(new Date(t.completed_at)) : t.start_date);
    return tasks
      .filter(t =>
        (t.task_type === 'DAILY' || t.task_type === 'DAILY_OTHER') &&
        t.status === 'COMPLETED' &&
        (includesMe(t.assigned_names) || includesMe(t.day_workers) || includesMe(t.evening_workers) || includesMe(t.night_workers) ||
          (t.task_type === 'DAILY_OTHER' && String(t.created_by_name || '').trim().toLowerCase() === me)) &&
        doneDate(t) >= cutoff
      )
      .sort((a, b) => String(b.completed_at || b.start_date).localeCompare(String(a.completed_at || a.start_date)));
  }, [tasks, isAdmin, currentUser]);

  const savePastRemarks = async () => {
    if (!pastRemarkEdit) return;
    const { task, text } = pastRemarkEdit;
    if (!myPastTasks.some(t => t.id === task.id)) {
      showCustomAlert('수정 불가', '최근 3일 이내의 본인 업무만 비고를 수정할 수 있습니다.');
      setPastRemarkEdit(null);
      return;
    }
    if ((task.remarks || '') === text) {
      // 내용은 그대로 두고 '전달'만 체크한 경우에도 전달은 저장합니다.
      const draft = remarkTransferRef.current;
      if (hasTransferTarget(draft) && text.trim()) {
        void flushRemarkTransfer(task, text);
        setPastRemarkEdit(null);
        showCustomAlert('전달 완료', '비고를 다음 업무로 전달했습니다.');
        return;
      }
      setPastRemarkEdit(null);
      return;
    }
    setPastRemarkSaving(true);
    try {
      const editedAt = new Date().toISOString();
      const { data, error } = await updateTask(task.id, { remarks: text, remarks_edited_at: editedAt }, { ifStatus: 'COMPLETED' });
      if (error) throw error;
      if (!data) throw new Error('업무를 찾을 수 없거나 상태가 변경되었습니다. 새로고침 후 다시 시도해 주세요.');
      setTasks(prev => prev.map(item => item.id === task.id ? { ...item, remarks: text, remarks_edited_at: data.remarks_edited_at || editedAt } : item));
      setPastRemarkEdit(null);
      void flushRemarkTransfer(task, text);
      showCustomAlert('저장 완료', '비고가 수정되었습니다.');
    } catch (err: any) {
      showCustomAlert('저장 실패', `비고를 저장하지 못했습니다.\n${err?.message || ''}`);
    } finally {
      setPastRemarkSaving(false);
    }
  };

  const getMyPendingTasks = () => {
    const myName = String(currentUser?.name || '').trim().toLowerCase();
    return tasks.filter(t => t.status !== 'COMPLETED' && t.task_type !== 'DAILY_OTHER' && (
      !myName ||
      (t.assigned_names || []).some(name => name.trim().toLowerCase() === myName) ||
      (t.day_workers || []).some(name => name.trim().toLowerCase() === myName) ||
      (t.night_workers || []).some(name => name.trim().toLowerCase() === myName)
    ));
  };

  return (
    <div className="bg-transparent min-h-screen w-full text-[#1F2937] p-0 m-0">
      <div className="relative w-full border-b border-white/70 p-2.5 sm:p-4 space-y-3">
        {/* 유리 효과는 뒤쪽 층에만 줍니다. 이 div에 직접 backdrop-blur를 주면 업무 등록·상세 팝업이 화면이 아니라 이 영역 안에 갇힙니다. */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 bg-white/70 backdrop-blur-md" />
        
        {/* Header */}
        <div className="flex flex-col gap-2.5 pb-2.5 border-b border-[#E2E5E9]">
          <div className="flex items-center justify-between gap-2">
            <h2 className="shrink-0 text-base font-bold">업무</h2>
            <div className="flex flex-wrap items-center justify-end gap-1.5 whitespace-nowrap">
              {(() => {
                const pendingCount = getMyPendingTasks().length;
                return (
                  <button
                    type="button"
                    aria-label="미완료 알림"
                    onClick={() => { setMyAssignedTasks(getMyPendingTasks()); setIsAlertOpen(true); }}
                    className="relative flex h-9 w-9 items-center justify-center rounded-lg border border-[#E2E5E9] bg-white text-[#243B5A] hover:bg-[#F5F6F8]"
                  >
                    <Bell className="h-4 w-4" />
                    {pendingCount > 0 && <span className="absolute -right-1 -top-1 min-w-[16px] rounded-full bg-red-600 px-1 text-center text-[10px] font-bold leading-4 text-white">{pendingCount}</span>}
                  </button>
                );
              })()}
              <button type="button" aria-label="새로고침" onClick={() => { setConsentRefreshKey(key => key + 1); void fetchTasks(); [...new Set([todayForUserStatus.slice(0, 7), ...Object.keys(cabinMonths)])].forEach(month => { void loadCabinMonth(month, true); }); }} disabled={isLoading}
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#E2E5E9] bg-white text-[#243B5A] hover:bg-[#F5F6F8] disabled:opacity-50">
                <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
              </button>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setIsTrashOpen(true)}
                  title="삭제한 업무 복원"
                  className="flex h-9 items-center gap-1 rounded-lg border border-[#E2E5E9] bg-white px-2.5 text-xs font-semibold text-[#64748B] hover:bg-[#F5F6F8] transition"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>휴지통</span>
                </button>
              )}
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setIsPendingTransferOpen(true)}
                  title="받을 업무를 찾지 못한 전달 비고"
                  className="flex h-9 items-center rounded-lg border border-[#E2E5E9] bg-white px-2.5 text-xs font-semibold text-[#64748B] hover:bg-[#F5F6F8] transition"
                >
                  전달 대기
                </button>
              )}
              {isAdmin && taskTab === 'DAILY' && dailySubTab === 'ACTIVE' && (
                <button
                  onClick={() => {
                    setImportTargetDate(formatDateToYYYYMMDD(new Date()));
                    setIsWeeklyImportModalOpen(true);
                  }}
                  className="flex h-9 items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 text-xs font-semibold text-[#2563EB] hover:bg-blue-100 transition"
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span>주간 불러오기</span>
                </button>
              )}
              {(isAdmin || (taskTab === 'DAILY' && dailySubTab === 'OTHER')) && (
                <button
                  onClick={() => handleOpenCreateModal(undefined, taskTab === 'DAILY' && dailySubTab === 'OTHER' ? 'DAILY_OTHER' : undefined)}
                  className="flex h-9 items-center gap-1 rounded-lg bg-[#243B5A] px-3.5 text-xs font-bold text-white shadow-xs hover:bg-[#1B2F49] transition-colors"
                >
                  <Plus className="h-4 w-4" />
                  <span>{taskTab === 'DAILY' && dailySubTab === 'OTHER' ? '야간등록' : '등록'}</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1 rounded-xl border border-[#E2E5E9] bg-[#F5F6F8] p-1">
            {([['DAILY', '일일업무'], ['WEEKLY', '주간업무'], ['CABIN', 'CABIN']] as const).map(([key, label]) => (
              <button
                key={key}
                onClick={() => { setTaskTab(key); setSelectedTaskIds([]); }}
                className={`h-9 rounded-lg text-xs font-bold text-center transition ${taskTab === key ? 'bg-[#243B5A] text-white shadow-2xs' : 'text-[#64748B] hover:text-[#1F2937]'}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {taskTab === 'VEHICLE' ? (
          null
        ) : (
          <>
        <details className="group rounded-xl border border-[#E2E5E9] bg-[#F8FAFC] text-xs shadow-2xs">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 [&::-webkit-details-marker]:hidden">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
              <span className="flex items-center gap-1 font-bold text-[#243B5A]"><Users className="h-3.5 w-3.5" /> 인원 현황</span>
              <span>근무 <strong className="text-emerald-600">{workingUsers.length}</strong></span>
              <span>휴무 <strong className="text-blue-600">{offUsers.length}</strong></span>
              <span className="text-[#94A3B8]">전체 {activeUsers.length}</span>
            </span>
            <ChevronDown className="h-4 w-4 shrink-0 text-[#64748B] transition-transform group-open:rotate-180" />
          </summary>
          <div className="space-y-2 border-t border-[#E2E5E9] px-3 py-2.5">
            <div className="text-[11px] text-[#475569]">
              근무중 {workingUsers.length}명 (Cabin 주간 {cabinDayWorkers.length} · Cabin 야간 {cabinNightWorkers.length} · 공정 {processWorkers.length})
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1 text-[11px] text-[#64748B]">
                <span className="font-semibold text-[#1F2937]">휴무자:</span>
                {offUsers.length > 0 ? <span className="font-medium text-blue-700">{offUsers.map(u => u.name).join(', ')}</span> : <span>없음</span>}
              </div>
              <button
                type="button"
                onClick={() => { setOffUserViewMode('TODAY_TOMORROW'); setOffUserSelectedDate(todayForUserStatus); setIsOffUserModalOpen(true); }}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#243B5A] bg-white px-2.5 py-1.5 text-[11px] font-bold text-[#243B5A] transition-colors hover:bg-[#F5F6F8]"
              >
                <CalendarIcon className="h-3.5 w-3.5" /> 휴무자 조회
              </button>
            </div>
          </div>
        </details>

        {isOffUserModalOpen && (() => {
          const today = todayForUserStatus;
          const tomorrowDate = new Date();
          tomorrowDate.setDate(tomorrowDate.getDate() + 1);
          const tomorrow = formatDateToYYYYMMDD(tomorrowDate);
          const dayAfterTomorrowDate = new Date();
          dayAfterTomorrowDate.setDate(dayAfterTomorrowDate.getDate() + 2);
          const dayAfterTomorrow = formatDateToYYYYMMDD(dayAfterTomorrowDate);
          const datesToShow = offUserViewMode === 'TODAY_TOMORROW'
            ? [tomorrow, dayAfterTomorrow]
            : offUserViewMode === 'TODAY'
              ? [today]
              : offUserViewMode === 'TOMORROW'
                ? [tomorrow]
                : offUserViewMode === 'DAY_AFTER_TOMORROW'
                  ? [dayAfterTomorrow]
                  : offUserViewMode === 'RANGE'
                    ? (() => {
                        if (!offUserRangeStartDate || !offUserRangeEndDate || offUserRangeStartDate > offUserRangeEndDate) return [];
                        const dates: string[] = [];
                        const cursor = new Date(`${offUserRangeStartDate}T00:00:00`);
                        const end = new Date(`${offUserRangeEndDate}T00:00:00`);
                        while (cursor <= end && dates.length < 366) {
                          dates.push(formatDateToYYYYMMDD(cursor));
                          cursor.setDate(cursor.getDate() + 1);
                        }
                        return dates;
                      })()
                    : offUserSelectedDate
                      ? [offUserSelectedDate]
                      : [];
          const formatKoreanDate = (date: string) => {
            const parsed = new Date(`${date}T00:00:00`);
            const weekday = ['일', '월', '화', '수', '목', '금', '토'][parsed.getDay()];
            return `${parsed.getFullYear()}년 ${parsed.getMonth() + 1}월 ${parsed.getDate()}일 (${weekday})`;
          };
          return (
            <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/30 p-3 sm:p-4" onClick={() => setIsOffUserModalOpen(false)}>
              <div role="dialog" aria-modal="true" aria-label="휴무자 조회" onClick={event => event.stopPropagation()} className="flex max-h-[min(88dvh,760px)] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[#E2E5E9] bg-white shadow-[0_12px_32px_rgba(15,23,42,0.2)]">
                <div className="flex items-center justify-between gap-3 border-b border-[#E2E5E9] bg-[#F8FAFC] px-4 py-3">
                  <div>
                    <h3 className="text-sm font-bold text-[#243B5A]">휴무자 조회</h3>
                    <p className="mt-0.5 text-[11px] text-[#64748B]">날짜별로 휴무 등록된 인원을 확인합니다.</p>
                  </div>
                  <button type="button" onClick={() => setIsOffUserModalOpen(false)} className="rounded-lg p-1.5 text-[#64748B] hover:bg-[#E2E8F0]" aria-label="휴무자 조회 닫기"><X className="h-4 w-4" /></button>
                </div>
                <div className="space-y-3 overflow-y-auto p-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="min-w-0 space-y-1">
                      <label className="block text-[11px] font-semibold text-[#1F2937]">조회 범위</label>
                      <AppStyledSelect
                        ariaLabel="휴무자 조회 범위 선택"
                        value={offUserViewMode}
                        onChange={(value) => setOffUserViewMode(value as 'TODAY_TOMORROW' | 'TODAY' | 'TOMORROW' | 'DAY_AFTER_TOMORROW' | 'CUSTOM' | 'RANGE')}
                        options={[
                          { value: 'TODAY_TOMORROW', label: '내일 + 모레' },
                          { value: 'TODAY', label: '오늘 휴무자' },
                          { value: 'TOMORROW', label: '내일 휴무자' },
                          { value: 'DAY_AFTER_TOMORROW', label: '모레 휴무자' },
                          { value: 'CUSTOM', label: '하루 날짜 선택' },
                          { value: 'RANGE', label: '기간 선택 (시작일 ~ 종료일)' },
                        ]}
                        className="h-9 w-full rounded-lg border border-[#E2E5E9] bg-white px-3 text-xs font-semibold text-[#243B5A] outline-none transition-colors focus:border-[#243B5A]"
                      />
                    </div>
                    {offUserViewMode === 'RANGE' ? (
                      <>
                        <div className="min-w-0">
                          <CalendarDatePicker
                            label="시작일"
                            value={offUserRangeStartDate}
                            onChange={setOffUserRangeStartDate}
                            className="h-9 rounded-lg border border-[#E2E5E9] bg-white px-3 text-xs text-[#1F2937] outline-none focus:border-[#243B5A]"
                          />
                        </div>
                        <div className="min-w-0">
                          <CalendarDatePicker
                            label="종료일"
                            value={offUserRangeEndDate}
                            onChange={setOffUserRangeEndDate}
                            className="h-9 rounded-lg border border-[#E2E5E9] bg-white px-3 text-xs text-[#1F2937] outline-none focus:border-[#243B5A]"
                          />
                        </div>
                      </>
                    ) : (
                      <div className="min-w-0">
                        <CalendarDatePicker
                          label="조회 날짜"
                          value={offUserSelectedDate}
                          onChange={(date) => { setOffUserSelectedDate(date); setOffUserViewMode('CUSTOM'); }}
                          className="h-9 rounded-lg border border-[#E2E5E9] bg-white px-3 text-xs text-[#1F2937] outline-none focus:border-[#243B5A]"
                        />
                      </div>
                    )}
                  </div>
                  {offUserViewMode === 'RANGE' && offUserRangeStartDate > offUserRangeEndDate && (
                    <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">종료일은 시작일보다 빠를 수 없습니다.</p>
                  )}
                  {offUserViewMode === 'RANGE' && datesToShow.length === 0 && offUserRangeStartDate <= offUserRangeEndDate && (
                    <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">조회할 기간을 선택해 주세요.</p>
                  )}
                  {datesToShow.map(date => {
                    const people = activeUsers.filter(user => isUserOffOnDate(user, date)).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
                    const dateLabel = date === today ? '오늘' : date === tomorrow ? '내일' : date === dayAfterTomorrow ? '모레' : '조회 날짜';
                    return (
                      <section key={date} className="overflow-hidden rounded-xl border border-[#E2E5E9]">
                        <div className="flex items-center justify-between gap-2 bg-[#F8FAFC] px-3 py-2">
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-[#243B5A]">{dateLabel} · {formatKoreanDate(date)}</div>
                          </div>
                          <span className="shrink-0 rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-bold text-blue-700">{people.length}명</span>
                        </div>
                        <div className="p-3">
                          {people.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {people.map(user => <span key={user.id || user.name} className="rounded-lg border border-blue-100 bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-blue-800">{user.name}{restCodeOf(user, date) !== '휴무' && <b className="ml-1">{restCodeOf(user, date)}</b>}</span>)}
                            </div>
                          ) : <p className="text-xs text-[#64748B]">등록된 휴무자가 없습니다.</p>}
                        </div>
                      </section>
                    );
                  })}
                </div>
                <div className="flex justify-end border-t border-[#E2E5E9] bg-white px-4 py-3">
                  <button type="button" onClick={() => setIsOffUserModalOpen(false)} className="rounded-lg bg-[#243B5A] px-4 py-2 text-xs font-bold text-white hover:bg-[#1B2F49]">닫기</button>
                </div>
              </div>
            </div>
          );
        })()}

        {taskTab === 'DAILY' && (
          <div className="flex items-center justify-between bg-[#F5F6F8] p-1 rounded-xl border border-[#E2E5E9] overflow-x-auto [&::-webkit-scrollbar]:h-1">
            <div className="flex space-x-1 shrink-0">
              <button
                onClick={() => { setDailySubTab('ACTIVE'); setSelectedTaskIds([]); }}
                className={`px-2.5 py-1 text-xs font-semibold rounded-lg flex items-center gap-1 transition ${dailySubTab === 'ACTIVE' ? 'bg-white text-[#243B5A] font-bold shadow-2xs border' : 'text-[#64748B]'}`}
              >
                <Clock className="h-3 w-3" />
                <span>진행중/대기</span>
              </button>
              <button
                onClick={() => { setDailySubTab('OTHER'); setSelectedTaskIds([]); setTableFilterTimeSlot('ALL'); }}
                className={`px-2.5 py-1 text-xs font-semibold rounded-lg flex items-center gap-1 transition ${dailySubTab === 'OTHER' ? 'bg-white text-[#243B5A] font-bold shadow-2xs border' : 'text-[#64748B]'}`}
              >
                <FileText className="h-3 w-3" />
                <span>야간진행</span>
              </button>
              <button
                onClick={() => { setDailySubTab('HISTORY'); setSelectedTaskIds([]); setTableFilterDate('ALL'); setActiveFilterDropdown(null); }}
                className={`px-2.5 py-1 text-xs font-semibold rounded-lg flex items-center gap-1 transition ${dailySubTab === 'HISTORY' ? 'bg-white text-[#243B5A] font-bold shadow-2xs border' : 'text-[#64748B]'}`}
              >
                <History className="h-3 w-3" />
                <span>완료이력</span>
              </button>
              {!isAdmin && (
                <button
                  onClick={() => { setDailySubTab('MINE'); setSelectedTaskIds([]); setTableFilterDate('ALL'); setActiveFilterDropdown(null); }}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-lg flex items-center gap-1 transition ${dailySubTab === 'MINE' ? 'bg-white text-[#243B5A] font-bold shadow-2xs border' : 'text-[#64748B]'}`}
                >
                  <CheckCircle2 className="h-3 w-3" />
                  <span>내 지난업무</span>
                </button>
              )}
              {isAdmin && dailySubTab === 'HISTORY' && (
  <button
    type="button"
    onClick={handleExportDailyHistoryExcel}
    className="shrink-0 rounded-lg bg-[#243B5A] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1B2F49]"
  >
    Excel 내려받기
  </button>
)}
            </div>
          </div>
        )}


        {((taskTab === 'DAILY' && dailySubTab === 'HISTORY') || (taskTab === 'CABIN' && cabinStatusSubTab === 'HISTORY')) && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-[#E2E5E9] bg-white px-3 py-2 text-[11px] text-[#64748B]">
            <span className="min-w-0">
              <span className="font-semibold text-[#243B5A]">{tasksLoadedFrom}</span> 이후 이력을 불러왔습니다.
              {isAdmin && taskTab === 'DAILY' && <span className="block text-[10px] text-[#94A3B8]">Excel은 불러온 범위만 내려받습니다.</span>}
            </span>
            <button type="button" onClick={() => loadMoreHistory(30)} disabled={isLoadingOlderTasks} className="shrink-0 rounded-lg border border-[#243B5A] bg-white px-3 py-1.5 text-[11px] font-bold text-[#243B5A] hover:bg-[#F5F6F8] disabled:opacity-50">
              {isLoadingOlderTasks ? '불러오는 중...' : '30일 더 불러오기'}
            </button>
          </div>
        )}

        {taskTab === 'CABIN' && (
          <div className="flex min-w-0 items-center gap-2 rounded-xl border border-[#E2E5E9] bg-[#F5F6F8] p-2">
            <Tag className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
            <label htmlFor="cabin-vessel-filter" className="shrink-0 text-xs font-bold text-[#1F2937]">호선</label>
            <div className="min-w-0 flex-1">
              <AppStyledSelect
                ariaLabel="CABIN 호선 선택"
                value={cabinSubTab}
                onChange={setCabinSubTab}
                options={[{ value: 'ALL', label: '전체 호선' }, ...vessels.map(v => ({ value: v.name, label: v.name }))]}
                className="h-9 w-full rounded-lg border border-[#E2E5E9] bg-white px-3 text-xs font-semibold text-[#243B5A] outline-none transition-colors focus:border-[#243B5A]"
              />
            </div>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setIsVesselManagerOpen(true)}
                className="flex h-9 shrink-0 items-center gap-1 rounded-lg border border-[#E2E5E9] bg-white px-2.5 text-xs font-semibold text-[#243B5A] transition-colors hover:bg-slate-50"
              >
                <Settings className="h-3.5 w-3.5" />
                <span>호선 관리</span>
              </button>
            )}
          </div>
        )}

        {taskTab === 'CABIN' && (
          <div className="flex items-center justify-between bg-[#F5F6F8] p-1 rounded-xl border border-[#E2E5E9] overflow-x-auto">
            <div className="flex space-x-1 shrink-0">
              <button onClick={() => { setCabinStatusSubTab('ACTIVE'); setSelectedTaskIds([]); }} className={`px-2.5 py-1 text-xs font-semibold rounded-lg flex items-center gap-1 ${cabinStatusSubTab === 'ACTIVE' ? 'bg-white text-[#243B5A] font-bold shadow-2xs border' : 'text-[#64748B]'}`}><Clock className="h-3 w-3" /><span>대기/진행</span></button>
              <button onClick={() => { setCabinStatusSubTab('HISTORY'); setSelectedTaskIds([]); }} className={`px-2.5 py-1 text-xs font-semibold rounded-lg flex items-center gap-1 ${cabinStatusSubTab === 'HISTORY' ? 'bg-white text-[#243B5A] font-bold shadow-2xs border' : 'text-[#64748B]'}`}><History className="h-3 w-3" /><span>완료이력</span></button>
            </div>
            {isAdmin && cabinSubTab !== 'ALL' && (
              <button onClick={() => handleOpenCreateModal(undefined, 'CABIN', cabinSubTab)} className="px-2.5 py-1 bg-[#243B5A] text-white rounded-lg text-xs font-semibold shrink-0 ml-1 hover:bg-[#1B2F49] transition-colors">
                등록
              </button>
            )}
          </div>
        )}

        {taskTab === 'CABIN' && cabinStatusSubTab === 'ACTIVE' && isAdmin && <>
          <CabinSchedule date={cabinDate} onDate={setCabinDate} data={cabinMonths[cabinMonthKey]} loading={cabinLoading} error={cabinError} onRefresh={() => loadCabinMonth(cabinMonthKey, true)} ship={cabinSubTab} onCall={handleCallWorker} />
          <div className="flex flex-wrap items-center justify-between gap-1 px-1 pt-1 text-xs font-bold text-[#243B5A]">
            직접 등록한 CABIN 업무
            {tasks.some((t) => t.status !== 'COMPLETED' && coveredByRoster(t, cabinDate)) && <span className="text-[11px] font-semibold text-[#64748B]">근무표와 겹치는 {tasks.filter((t) => t.status !== 'COMPLETED' && coveredByRoster(t, cabinDate)).length}건은 숨겼습니다.</span>}
          </div>
        </>}

        {(taskTab === 'WEEKLY' || taskTab === 'DAILY' || taskTab === 'CABIN') && isAdmin && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-dashed border-[#E2E5E9] bg-white/70 px-3 py-2 text-[11px] text-[#64748B]">
            <span>{selectedTaskIds.length > 0 ? `${selectedTaskIds.length}개 선택됨 · 하단 메뉴에서 작업` : '업무를 선택하면 하단에 작업 메뉴가 표시됩니다.'}</span>
            <label className="flex shrink-0 items-center gap-1.5 font-semibold text-[#243B5A]">
              <input type="checkbox" checked={filteredTasks.length > 0 && filteredTasks.every((task) => selectedTaskIds.includes(task.id))} onChange={(e) => handleSelectAllVisible(e.target.checked)} className="accent-[#243B5A]" />
              전체 선택
            </label>
          </div>
        )}

        {isLoading ? (
          <div className="text-center py-16 text-xs text-[#64748B]">로딩 중...</div>
        ) : taskTab === 'DAILY' && dailySubTab === 'MINE' ? (
          <div className="space-y-2">
            <p className="rounded-lg border border-[#E2E5E9] bg-white px-3 py-2 text-[11px] text-[#64748B]">
              완료한 내 업무를 3일 전까지 볼 수 있고, 비고를 수정할 수 있습니다. 3일이 지난 업무는 목록에서 사라집니다.
            </p>
            {myPastTasks.length === 0 ? (
              <div className="rounded-xl border bg-white py-10 text-center text-xs text-[#64748B]">최근 3일 이내에 완료한 내 업무가 없습니다.</div>
            ) : myPastTasks.map(t => (
              <div key={`mine-${t.id}`} className="rounded-xl border bg-white p-3 shadow-2xs">
                <div className="mb-1 flex flex-wrap items-center gap-1 text-[11px]">
                  <span className="font-bold text-[#243B5A]">{t.category || '호선 미지정'}</span>
                  {t.cargo_hold && <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-semibold text-indigo-700">{t.cargo_hold}</span>}
                  <span className="font-mono text-[#64748B]">{formatToShortDate(t.start_date)}</span>
                  {t.time_slot && <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[#2563EB]">{formatShortTimeSlot(t.time_slot)}</span>}
                  <span className={`rounded px-1.5 py-0.5 font-semibold ${t.completion_pending_review ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600'}`}>{t.completion_pending_review ? '관리자 확인 대기' : '완료'}</span>
                </div>
                <div className="break-words text-sm font-bold text-[#1F2937]">{t.title}</div>
                <div className="mt-2 rounded-lg bg-[#F8FAFC] px-2.5 py-2 text-xs text-[#475569]">
                  <span className="mb-0.5 block text-[10px] font-bold text-[#94A3B8]">비고{t.remarks_edited_at ? ' (수정됨)' : ''}</span>
                  <span className="whitespace-pre-line break-words">{t.remarks || '비고 없음'}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setPastRemarkEdit({ task: t, text: t.remarks || '' })}
                  className="mt-2 flex h-10 w-full items-center justify-center gap-1.5 rounded-lg border border-[#243B5A] bg-white text-xs font-bold text-[#243B5A] active:bg-[#F5F6F8]"
                >
                  <Pencil className="h-3.5 w-3.5" /> 비고 수정
                </button>
              </div>
            ))}
          </div>
        ) : taskTab === 'DAILY' ? (
          <>
          <div className="md:hidden space-y-2">
            <div className="relative grid grid-cols-2 gap-2 rounded-xl border border-[#E2E5E9] bg-white p-2">
              <button
                type="button"
                onClick={() => setActiveFilterDropdown(activeFilterDropdown === 'mobile-vessel' ? null : 'mobile-vessel')}
                className={`flex min-w-0 items-center justify-between gap-1 rounded-lg bg-[#243B5A] px-2.5 py-2 text-left text-xs font-bold text-white ${dailySubTab === 'HISTORY' ? 'col-span-2' : ''}`}
              >
                <span className="truncate">▶ 호선 선택: {tableFilterVessel === 'ALL' ? '전체' : tableFilterVessel}</span>
                <ChevronDown className="h-4 w-4 shrink-0" />
              </button>
              {dailySubTab !== 'HISTORY' && <button
                type="button"
                onClick={() => setActiveFilterDropdown(activeFilterDropdown === 'mobile-date' ? null : 'mobile-date')}
                className="flex min-w-0 items-center justify-between gap-1 rounded-lg bg-[#243B5A] px-2.5 py-2 text-left text-xs font-bold text-white"
              >
                <span className="truncate">▶ 일자 선택: {tableFilterDate === 'ALL' ? '전체' : formatToShortDate(tableFilterDate)}</span>
                <ChevronDown className="h-4 w-4 shrink-0" />
              </button>}
              {activeFilterDropdown === 'mobile-vessel' && (
                <div className="absolute left-2 top-full z-50 mt-1 max-h-60 w-[calc(50%-0.5rem)] overflow-y-auto rounded-lg border bg-white p-1.5 text-[#1F2937] shadow-xl">
                  <button type="button" onClick={() => { setTableFilterVessel('ALL'); setActiveFilterDropdown(null); }} className="block w-full rounded px-3 py-2 text-left text-xs font-semibold hover:bg-slate-100">전체 호선</button>
                  {vessels.map(v => <button key={v.id} type="button" onClick={() => { setTableFilterVessel(v.name); setActiveFilterDropdown(null); }} className="block w-full rounded px-3 py-2 text-left text-xs hover:bg-slate-100">{v.name}</button>)}
                </div>
              )}
              {dailySubTab !== 'HISTORY' && activeFilterDropdown === 'mobile-date' && (
                <div className="absolute right-2 top-full z-50 mt-1 max-h-60 w-[calc(50%-0.5rem)] overflow-y-auto rounded-lg border bg-white p-1.5 text-[#1F2937] shadow-xl">
                  <button type="button" onClick={() => { setTableFilterDate('ALL'); setActiveFilterDropdown(null); }} className="block w-full rounded px-3 py-2 text-left text-xs font-semibold hover:bg-slate-100">전체 날짜</button>
                  {Array.from(new Set(tasks.filter(t => (t.task_type === 'DAILY' || t.task_type === 'DAILY_OTHER') && Boolean(t.start_date) && t.start_date >= formatDateToYYYYMMDD(new Date())).map(t => t.start_date).filter((d): d is string => Boolean(d)))).sort((a, b) => b.localeCompare(a)).map(dStr => (
                    <button key={dStr} type="button" onClick={() => { setTableFilterDate(dStr); setActiveFilterDropdown(null); }} className="block w-full rounded px-3 py-2 text-left font-mono text-xs hover:bg-slate-100">{formatToShortDate(dStr)}</button>
                  ))}
                </div>
              )}
              {((dailySubTab !== 'HISTORY' && tableFilterDate !== 'ALL') || tableFilterVessel !== 'ALL') && <button type="button" onClick={() => { setTableFilterDate('ALL'); setTableFilterVessel('ALL'); }} className="col-span-2 rounded-lg border px-2 py-1.5 text-xs text-[#64748B] hover:bg-[#F5F6F8]">필터 전체 해제</button>}
            </div>
            {filteredTasks.length === 0 ? (
              <div className="rounded-xl border bg-white py-10 text-center text-xs text-[#64748B]">
                {dailySubTab === 'ACTIVE' ? '등록된 진행중/대기 일일 업무가 없습니다.' : dailySubTab === 'OTHER' ? '등록된 야간업무진행가 없습니다.' : '완료 이력이 없습니다.'}
              </div>
            ) : filteredTasks.map((t) => (
              <div key={`mobile-${t.id}`} className={`rounded-xl border bg-white p-3 shadow-2xs transition-colors ${selectedTaskIds.includes(t.id) ? 'border-[#243B5A] ring-2 ring-[#243B5A]/15' : 'border-[#E2E5E9] hover:border-[#243B5A]'}`} onClick={() => handleOpenTaskDetail(t)}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex flex-wrap items-center gap-1 text-[11px]">
                      <span className="font-bold text-[#243B5A]">{t.category || '호선 미지정'}</span>
                      {t.cargo_hold && <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-semibold text-indigo-700">{t.cargo_hold}</span>}
                      <span className="font-mono text-[#64748B]">{formatToShortDate(t.start_date)}</span>
                      {t.time_slot && <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[#2563EB]">{formatShortTimeSlot(t.time_slot)}</span>}
                    {t.task_type === 'DAILY' && (t.photo_paths || []).length > 0 && (
  <span className="font-bold text-emerald-600 whitespace-nowrap">
    📷 사진 참조
  </span>
)}
                    </div>
                    <div className="break-words text-sm font-bold text-[#1F2937]">{t.title}{renderTaskNewBadge(t)}{dailySubTab === 'HISTORY' && wasCompletedHistoryRemarksEdited(t) && <span className="ml-1 text-[10px] font-bold text-green-600">비고 수정됨</span>}</div>
                  </div>
                  {isAdmin && <input type="checkbox" checked={selectedTaskIds.includes(t.id)} onClick={(e) => e.stopPropagation()} onChange={(e) => toggleTaskSelection(t.id, e.target.checked)} className="mt-1 accent-[#243B5A]" aria-label="업무 선택" />}
                </div>
                {t.description && <p className="mt-2 whitespace-pre-wrap break-words text-xs text-[#64748B]">{t.description}</p>}
                <div className="mt-2 flex flex-wrap items-center gap-1" onClick={(e) => e.stopPropagation()}>
                  {renderStatusBadge(t)}
                  {(t.task_type === 'DAILY' || t.task_type === 'DAILY_OTHER') && t.completion_pending_review === true && <span className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">관리자 확인 대기</span>}
                </div>
                {renderTaskConsentSummary(t)}
                <div className="mt-3 border-t border-slate-100 pt-2" onClick={(e) => e.stopPropagation()}>
                  <div className="mb-1 text-[10px] font-bold text-[#64748B]">인원 ({t.assigned_names?.length || 0}명)</div>
                  {t.assigned_names?.length ? (
                    <div className="flex flex-wrap gap-1.5">
                      {t.assigned_names.map((name) => <button key={`${t.id}-mobile-${name}`} type="button" onClick={() => handleCallWorker(name)} className="inline-flex items-center gap-1 rounded-full border border-blue-100 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-[#243B5A] hover:bg-blue-100 transition-colors"><span>📞</span><span>{name}</span></button>)}
                    </div>
                  ) : <div className="text-xs text-[#94A3B8]">미지정</div>}
                </div>
                <div className="mt-2 flex items-center justify-end gap-2" onClick={(e) => e.stopPropagation()}>
                  {isAdmin && (t.task_type === 'DAILY' || t.task_type === 'DAILY_OTHER') && t.status === 'COMPLETED' && t.completion_pending_review === true && <button type="button" onClick={() => handleFinalizeDailyTask(t)} className="rounded bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors">관리자 확인</button>}
                  {t.task_type === 'DAILY_OTHER' && canManageTask(t) && <><button type="button" onClick={() => handleOpenTaskEdit(t)} className="rounded border px-2 py-1.5 text-xs font-semibold text-[#243B5A] hover:bg-[#F5F6F8]"><Pencil className="mr-1 inline h-3 w-3" />수정</button><button type="button" onClick={() => handleDeleteTask(t.id)} className="rounded border border-red-200 px-2 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50"><Trash2 className="mr-1 inline h-3 w-3" />삭제</button></>}
                  {dailySubTab === 'HISTORY' && isAdmin && t.task_type === 'DAILY' && <button type="button" onClick={() => handleDeleteTask(t.id)} className="rounded border border-red-200 px-2 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50"><Trash2 className="mr-1 inline h-3 w-3" />삭제</button>}
                </div>
              </div>
            ))}
          </div>

          <div className="hidden md:block w-full rounded-xl border bg-white shadow-2xs overflow-visible">
            <table className="w-full text-left border-collapse text-[10px] sm:text-[11px] table-fixed">
              <thead>
                <tr className="bg-[#243B5A] text-white">
                  {isAdmin && (
                    <th className="p-1.5 w-6 text-center border-r border-white/20 last:border-r-0">
                      <input type="checkbox" checked={filteredTasks.length > 0 && filteredTasks.every((task) => selectedTaskIds.includes(task.id))} onChange={(e) => handleSelectAllVisible(e.target.checked)} className="accent-white cursor-pointer" />
                    </th>
                  )}
                  
                  <th className="p-1 font-bold text-center w-[14%] relative border-r border-white/20 last:border-r-0">
                    <div className="flex items-center justify-center gap-1 cursor-pointer" onClick={() => setActiveFilterDropdown(activeFilterDropdown === 'vessel' ? null : 'vessel')}>
                      <span className="truncate">호선{tableFilterVessel !== 'ALL' ? `(${tableFilterVessel})` : ''}</span>
                      <span className="text-[10px] text-blue-200 font-bold">▶</span>
                    </div>
                    {activeFilterDropdown === 'vessel' && (
                      <div className="absolute top-full left-0 z-50 bg-white text-[#1F2937] border shadow-lg rounded-lg p-1.5 mt-1 min-w-[100px] space-y-1">
                        <div className="font-bold text-[10px] text-[#64748B] border-b pb-1">호선 선택</div>
                        <button onClick={() => { setTableFilterVessel('ALL'); setActiveFilterDropdown(null); }} className="block w-full text-left px-2 py-1 hover:bg-slate-100 rounded text-[11px]">전체</button>
                        {vessels.map(v => (
                          <button key={v.id} onClick={() => { setTableFilterVessel(v.name); setActiveFilterDropdown(null); }} className="block w-full text-left px-2 py-1 hover:bg-slate-100 rounded text-[11px] truncate">{v.name}</button>
                        ))}
                      </div>
                    )}
                  </th>

                  <th className="p-1 font-bold text-center w-[10%] relative border-r border-white/20 last:border-r-0">
                    <div className="flex items-center justify-center gap-1 cursor-pointer" onClick={() => setActiveFilterDropdown(activeFilterDropdown === 'cargo' ? null : 'cargo')}>
                      <span className="truncate">화물창{tableFilterCargoHold !== 'ALL' ? `(${tableFilterCargoHold})` : ''}</span>
                      <span className="text-[10px] text-blue-200 font-bold">▶</span>
                    </div>
                    {activeFilterDropdown === 'cargo' && (
                      <div className="absolute top-full left-0 z-50 bg-white text-[#1F2937] border shadow-lg rounded-lg p-1.5 mt-1 min-w-[100px] space-y-1">
                        <div className="font-bold text-[10px] text-[#64748B] border-b pb-1">화물창 선택</div>
                        <button onClick={() => { setTableFilterCargoHold('ALL'); setActiveFilterDropdown(null); }} className="block w-full text-left px-2 py-1 hover:bg-slate-100 rounded text-[11px]">전체</button>
                        {Array.from(new Set(tasks.map(t => t.cargo_hold).filter(Boolean))).map(hold => (
                          <button key={hold} onClick={() => { setTableFilterCargoHold(hold!); setActiveFilterDropdown(null); }} className="block w-full text-left px-2 py-1 hover:bg-slate-100 rounded text-[11px] truncate">{hold}</button>
                        ))}
                      </div>
                    )}
                  </th>

                  <th className={`p-1 font-bold text-center w-[10%] ${dailySubTab === 'HISTORY' ? '' : 'relative'}`}>
                    {dailySubTab === 'HISTORY' ? (
                      <span>일자</span>
                    ) : (
                      <>
                        <div className="flex items-center justify-center gap-1 cursor-pointer" onClick={() => setActiveFilterDropdown(activeFilterDropdown === 'date' ? null : 'date')}>
                          <span className="truncate">일자{tableFilterDate !== 'ALL' ? `(${formatToShortDate(tableFilterDate)})` : ''}</span>
                          <span className="text-[10px] text-blue-200 font-bold">▶</span>
                        </div>
                        {activeFilterDropdown === 'date' && (
                          <div className="absolute top-full left-0 z-50 bg-white text-[#1F2937] border shadow-lg rounded-lg p-1.5 mt-1 min-w-[110px] max-h-60 overflow-y-auto space-y-1">
                            <div className="font-bold text-[10px] text-[#64748B] border-b pb-1">일자 선택</div>
                            <button onClick={() => { setTableFilterDate('ALL'); setActiveFilterDropdown(null); }} className="block w-full text-left px-2 py-1 hover:bg-slate-100 rounded text-[11px]">전체</button>
                            {Array.from(new Set(tasks.filter(t => (t.task_type === 'DAILY' || t.task_type === 'DAILY_OTHER') && Boolean(t.start_date) && t.start_date >= formatDateToYYYYMMDD(new Date())).map(t => t.start_date).filter((d): d is string => Boolean(d)))).sort((a, b) => b.localeCompare(a)).map(dStr => (
                              <button key={dStr} onClick={() => { setTableFilterDate(dStr); setActiveFilterDropdown(null); }} className="block w-full text-left px-2 py-1 hover:bg-slate-100 rounded text-[11px] font-mono">{formatToShortDate(dStr)}</button>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </th>

                  {dailySubTab !== 'OTHER' && (
                    <th className="p-1 font-bold text-center w-[9%] relative border-r border-white/20 last:border-r-0">
                      <div className="flex items-center justify-center gap-1 cursor-pointer" onClick={() => setActiveFilterDropdown(activeFilterDropdown === 'timeslot' ? null : 'timeslot')}>
                        <span className="truncate">시간대{tableFilterTimeSlot !== 'ALL' ? `(${tableFilterTimeSlot})` : ''}</span>
                        <span className="text-[10px] text-blue-200 font-bold">▶</span>
                      </div>
                      {activeFilterDropdown === 'timeslot' && (
                        <div className="absolute top-full left-0 z-50 bg-white text-[#1F2937] border shadow-lg rounded-lg p-1.5 mt-1 min-w-[90px] space-y-1">
                          <div className="font-bold text-[10px] text-[#64748B] border-b pb-1">시간대 선택</div>
                          <button onClick={() => { setTableFilterTimeSlot('ALL'); setActiveFilterDropdown(null); }} className="block w-full text-left px-2 py-1 hover:bg-slate-100 rounded text-[11px]">전체</button>
                          <button onClick={() => { setTableFilterTimeSlot('오전'); setActiveFilterDropdown(null); }} className="block w-full text-left px-2 py-1 hover:bg-slate-100 rounded text-[11px]">오전</button>
                          <button onClick={() => { setTableFilterTimeSlot('오후'); setActiveFilterDropdown(null); }} className="block w-full text-left px-2 py-1 hover:bg-slate-100 rounded text-[11px]">오후</button>
                          <button onClick={() => { setTableFilterTimeSlot('야간'); setActiveFilterDropdown(null); }} className="block w-full text-left px-2 py-1 hover:bg-slate-100 rounded text-[11px]">야간</button>
                          <button onClick={() => { setTableFilterTimeSlot('종일'); setActiveFilterDropdown(null); }} className="block w-full text-left px-2 py-1 hover:bg-slate-100 rounded text-[11px]">종일</button>
                        </div>
                      )}
                    </th>
                  )}

                  <th className="p-1 font-bold text-center w-[12%] relative border-r border-white/20 last:border-r-0">
                    <div className="flex items-center justify-center gap-1 cursor-pointer" onClick={() => setActiveFilterDropdown(activeFilterDropdown === 'status' ? null : 'status')}>
                      <span className="truncate">상태버튼{tableFilterStatus !== 'ALL' ? `(${tableFilterStatus === 'PENDING' ? '대기' : tableFilterStatus === 'IN_PROGRESS' ? '진행중' : '완료'})` : ''}</span>
                      <span className="text-[10px] text-blue-200 font-bold">▶</span>
                    </div>
                    {activeFilterDropdown === 'status' && (
                      <div className="absolute top-full right-0 z-50 bg-white text-[#1F2937] border shadow-lg rounded-lg p-1.5 mt-1 min-w-[90px] space-y-1">
                        <div className="font-bold text-[10px] text-[#64748B] border-b pb-1">상태 선택</div>
                        <button onClick={() => { setTableFilterStatus('ALL'); setActiveFilterDropdown(null); }} className="block w-full text-left px-2 py-1 hover:bg-slate-100 rounded text-[11px]">전체</button>
                        <button onClick={() => { setTableFilterStatus('PENDING'); setActiveFilterDropdown(null); }} className="block w-full text-left px-2 py-1 hover:bg-slate-100 rounded text-[11px]">대기</button>
                        <button onClick={() => { setTableFilterStatus('IN_PROGRESS'); setActiveFilterDropdown(null); }} className="block w-full text-left px-2 py-1 hover:bg-slate-100 rounded text-[11px]">진행중</button>
                        <button onClick={() => { setTableFilterStatus('COMPLETED'); setActiveFilterDropdown(null); }} className="block w-full text-left px-2 py-1 hover:bg-slate-100 rounded text-[11px]">완료</button>
                      </div>
                    )}
                  </th>

                  <th className="p-1 font-bold text-center w-[9%] border-r border-white/20 last:border-r-0">관리</th>
                  <th className="p-1 font-bold w-[36%] border-r border-white/20 last:border-r-0">인원</th>
                </tr>
              </thead>
              <tbody>
                {filteredTasks.length === 0 ? (
                  <tr>
                    <td colSpan={isAdmin ? (dailySubTab === 'OTHER' ? 7 : 8) : (dailySubTab === 'OTHER' ? 6 : 7)} className="text-center py-12 text-[#64748B]">
                      {dailySubTab === 'ACTIVE' ? '등록된 진행중/대기 일일 업무가 없습니다.' : dailySubTab === 'OTHER' ? '등록된 야간업무진행가 없습니다.' : '완료 이력이 없습니다.'}
                    </td>
                  </tr>
                ) : (
                  filteredTasks.map((t, rowIndex) => {
                    const dateChanged = rowIndex === 0 || filteredTasks[rowIndex - 1]?.start_date !== t.start_date;
                    const dateGroupIndex = filteredTasks.slice(0, rowIndex + 1).reduce((count, item, index, arr) => {
                      return index === 0 || item.start_date !== arr[index - 1]?.start_date ? count + 1 : count;
                    }, 0) - 1;
                    const dateGroupBackground = dateGroupIndex % 2 === 0 ? 'bg-white' : 'bg-slate-50';
                    return (
                    <tr key={t.id} className={`${dateGroupBackground} ${selectedTaskIds.includes(t.id) ? 'bg-blue-50 ring-1 ring-inset ring-[#243B5A]' : 'hover:bg-blue-50'} transition cursor-pointer ${dateChanged && rowIndex > 0 ? 'border-t-[3px] border-double border-slate-400' : 'border-t border-[#E2E5E9]'}`} onClick={() => handleOpenTaskDetail(t)}>
                      {isAdmin && (
                        <td className="p-1.5 text-center border-r border-slate-200 last:border-r-0" onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" checked={selectedTaskIds.includes(t.id)} onChange={(e) => toggleTaskSelection(t.id, e.target.checked)} className="accent-[#243B5A]" />
                        </td>
                      )}
  <td className="p-1 font-bold text-[#243B5A] text-center truncate border-r border-slate-200 last:border-r-0" title={t.category || '-'}>{t.category || '-'}</td>
                      <td className="p-1 font-semibold text-indigo-700 text-center truncate border-r border-slate-200 last:border-r-0" title={t.cargo_hold || '-'}>{t.cargo_hold || '-'}</td>
                      <td className="p-1 font-mono text-[#64748B] text-center truncate border-r border-slate-200 last:border-r-0" title={formatToShortDate(t.start_date)}>{formatToShortDate(t.start_date)}</td>
                      {dailySubTab !== 'OTHER' && <td className="p-1 font-mono text-[#2563EB] text-center truncate border-r border-slate-200 last:border-r-0" title={formatShortTimeSlot(t.time_slot)}>{formatShortTimeSlot(t.time_slot) || '-'}</td>}
                      <td className="p-1 text-center truncate border-r border-slate-200 last:border-r-0" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-center gap-1">
                          {renderStatusBadge(t)}
                         {(dailySubTab === 'HISTORY' || dailySubTab === 'OTHER') &&
  wasCompletedHistoryRemarksEdited(t) &&
  <span className="ml-1 whitespace-nowrap text-[9px] font-bold text-green-600">비고 수정됨</span>}
                          {(t.task_type === 'DAILY' || t.task_type === 'DAILY_OTHER') && t.completion_pending_review === true && (
                            <span className="px-1 py-0.5 bg-amber-50 text-amber-800 border border-amber-300 rounded text-[9px] font-bold">관리자 확인 대기</span>
                          )}

                        </div>
                        {renderTaskConsentSummary(t)}
                      </td>
                      <td className="p-1 text-center border-r border-slate-200 last:border-r-0" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-center gap-1">
                          {isAdmin && (t.task_type === 'DAILY' || t.task_type === 'DAILY_OTHER') && t.status === 'COMPLETED' && t.completion_pending_review === true && (
                            <button onClick={() => handleFinalizeDailyTask(t)} className="min-w-[54px] px-2 py-1 bg-emerald-600 text-white rounded font-semibold text-[10px] text-center hover:bg-emerald-700">관리자 확인</button>
                          )}
                          {t.task_type === 'DAILY_OTHER' && canManageTask(t) && (
                            <>
                              <button onClick={() => handleOpenTaskEdit(t)} className="inline-flex items-center justify-center p-1 text-[#243B5A] hover:bg-slate-200 rounded"><Pencil className="h-3.5 w-3.5" /></button>
                              <button onClick={() => handleDeleteTask(t.id)} className="inline-flex items-center justify-center p-1 text-red-600 hover:bg-slate-200 rounded"><Trash2 className="h-3.5 w-3.5" /></button>
                            </>
                          )}
                          {dailySubTab === 'HISTORY' && isAdmin && t.task_type === 'DAILY' && (
                            <button onClick={() => handleDeleteTask(t.id)} className="inline-flex items-center justify-center p-1 text-red-600 hover:bg-slate-200 rounded"><Trash2 className="h-3.5 w-3.5" /></button>
                          )}
                        </div>
                      </td>
                      <td className="p-1 text-[#64748B] align-top whitespace-normal border-r border-slate-200 last:border-r-0" title={t.assigned_names?.join(', ') || '미지정'}>
                        <div className="mb-1 text-[10px] font-bold text-[#64748B]">인원 {t.assigned_names?.length || 0}명</div>
                        {t.assigned_names?.length ? (
                          <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5 text-[11px] leading-4">
                            {t.assigned_names.map((name, idx) => (
                              <span key={`${t.id}-${name}`} className="whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); handleCallWorker(name); }}
                                  className="font-medium text-[#1F2937] hover:text-[#2563EB] hover:underline"
                                  title="클릭 시 전화 연결"
                                >
                                  {name}
                                </button>{idx < (t.assigned_names?.length || 0) - 1 ? ',' : ''}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-[11px]">미지정</span>
                        )}
                      </td>
                    </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          </>
        ) : taskTab === 'WEEKLY' ? (
          <div className="space-y-3">
            <div className="flex flex-col sm:flex-row items-center justify-between pb-2.5 border-b gap-2">
              <div className="flex items-center space-x-2">
                <button
                  onClick={() => handleWeekArrowClick('prev')}
                  onMouseDown={startWeekJumpLongPress}
                  onMouseUp={cancelWeekJumpLongPress}
                  onMouseLeave={cancelWeekJumpLongPress}
                  onTouchStart={startWeekJumpLongPress}
                  onTouchEnd={cancelWeekJumpLongPress}
                  onTouchCancel={cancelWeekJumpLongPress}
                  onContextMenu={event => event.preventDefault()}
                  className="p-1.5 border rounded-lg hover:bg-[#F5F6F8] transition-colors"
                  title="짧게 누르면 이전 주, 2초 이상 누르면 주 선택"
                ><ChevronLeft className="h-4 w-4" /></button>
                <div className="relative">
                  <span className="text-xs sm:text-sm font-bold font-mono select-none">{weekDays[0].displayDate} ~ {weekDays[6].displayDate} 일정</span>
                  {isWeekJumpOpen && (
                    <div className="absolute left-1/2 top-[calc(100%+8px)] z-[90] max-h-64 w-56 -translate-x-1/2 overflow-y-auto rounded-xl border border-[#E2E5E9] bg-white p-2 shadow-[0_12px_32px_rgba(15,23,42,0.18)]">
                      <div className="flex items-center justify-between border-b border-[#E2E5E9] px-2 pb-2 text-xs font-bold text-[#243B5A]">
                        <span>이동할 주 선택</span>
                        <button type="button" onClick={() => setIsWeekJumpOpen(false)} className="rounded p-1 text-[#64748B] hover:bg-[#F5F6F8]"><X className="h-3.5 w-3.5" /></button>
                      </div>
                      {availableWeekStarts.map(([dateKey, monday]) => {
                        const sunday = new Date(monday);
                        sunday.setDate(sunday.getDate() + 6);
                        const endKey = formatDateToYYYYMMDD(sunday);
                        return (
                          <button key={dateKey} type="button" onClick={() => { setCurrentWeekMonday(new Date(monday)); setSelectedTaskIds([]); setIsWeekJumpOpen(false); }} className={`mt-1 flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs ${dateKey === formatDateToYYYYMMDD(currentWeekMonday) ? 'bg-[#243B5A] font-bold text-white' : 'text-[#1F2937] hover:bg-[#F5F6F8]'}`}>
                            <span>{dateKey.slice(0, 4)}.{dateKey.slice(5, 7)}.{dateKey.slice(8, 10)} 주</span>
                            <span className={dateKey === formatDateToYYYYMMDD(currentWeekMonday) ? 'text-blue-100' : 'text-[#64748B]'}>~ {endKey.slice(5, 10).replace('-', '.')}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
                <button
                  onClick={() => handleWeekArrowClick('next')}
                  onMouseDown={startWeekJumpLongPress}
                  onMouseUp={cancelWeekJumpLongPress}
                  onMouseLeave={cancelWeekJumpLongPress}
                  onTouchStart={startWeekJumpLongPress}
                  onTouchEnd={cancelWeekJumpLongPress}
                  onTouchCancel={cancelWeekJumpLongPress}
                  onContextMenu={event => event.preventDefault()}
                  className="p-1.5 border rounded-lg hover:bg-[#F5F6F8] transition-colors"
                  title="짧게 누르면 다음 주, 2초 이상 누르면 주 선택"
                ><ChevronRight className="h-4 w-4" /></button>
                <button onClick={() => { setCurrentWeekMonday(getMonday(new Date())); setSelectedTaskIds([]); }} className="text-xs px-2.5 py-1 bg-[#F5F6F8] border rounded-lg font-semibold ml-2 hover:bg-[#EEF2F7] transition-colors">오늘</button>
              </div>

              <div className="flex w-full flex-nowrap items-center justify-end gap-1 sm:w-auto sm:gap-2">
                {isAdmin && (
                  <>
                    <MonthOnlyPicker value={selectedExportMonth} onChange={setSelectedExportMonth} />
                    <button onClick={() => { void handleExportWeeklyExcel(); }} className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-emerald-600 px-2 py-1.5 text-[10px] font-semibold text-white transition hover:bg-emerald-700 sm:px-3 sm:text-xs"><FileSpreadsheet className="h-3 w-3 sm:h-3.5 sm:w-3.5" /><span className="hidden sm:inline">Excel 내려받기</span><span className="sm:hidden">Excel</span></button>
                    <button onClick={handleRequestMonthlyWeeklyDelete} className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-red-600 px-2 py-1.5 text-[10px] font-semibold text-white transition hover:bg-red-700 sm:px-3 sm:text-xs"><Trash2 className="h-3 w-3 sm:h-3.5 sm:w-3.5" /><span>월 삭제</span></button>
                  </>
                )}
                <div className="flex shrink-0 space-x-1 rounded-lg border bg-[#F5F6F8] p-1">
                  <button onClick={() => setWeeklyViewMode('GRID')} className={`flex items-center gap-1 rounded-md px-2 py-1 text-[10px] font-semibold sm:px-2.5 sm:text-xs ${weeklyViewMode === 'GRID' ? 'bg-[#243B5A] text-white' : 'text-[#64748B]'}`}><LayoutGrid className="h-3 w-3 sm:h-3.5 sm:w-3.5" /><span className="hidden sm:inline">가로</span></button>
                  <button onClick={() => setWeeklyViewMode('LIST')} className={`flex items-center gap-1 rounded-md px-2 py-1 text-[10px] font-semibold sm:px-2.5 sm:text-xs ${weeklyViewMode === 'LIST' ? 'bg-[#243B5A] text-white' : 'text-[#64748B]'}`}><List className="h-3 w-3 sm:h-3.5 sm:w-3.5" /><span className="hidden sm:inline">세로</span></button>
                </div>
              </div>
            </div>

            {weeklyViewMode === 'GRID' ? (
              <div className="overflow-x-auto pb-2 [&::-webkit-scrollbar]:h-2">
                <div className="grid grid-cols-7 gap-2 min-w-[900px]">
                  {weekDays.map((day) => {
                    const dayTasks = filteredTasks.filter((t) => t.start_date === day.dateStr);
                    return (
                      <div key={day.dateStr} className={`rounded-lg border p-1 sm:p-2 min-h-[260px] sm:min-h-[360px] min-w-0 flex flex-col ${day.isToday ? 'border-2 border-amber-400 bg-amber-50 shadow-[0_0_0_3px_rgba(251,191,36,0.25)]' : 'bg-white'}`}>
                        <div className="flex items-center justify-between gap-0.5 pb-1 mb-1 border-b min-w-0">
                          <span className={`font-bold text-[9px] sm:text-xs truncate ${day.label.startsWith('토') ? 'text-[#2563EB]' : day.label.startsWith('일') ? 'text-[#DC2626]' : 'text-[#1F2937]'}`}>{day.isToday && <span className="mr-1 rounded bg-amber-500 px-1 py-0.5 text-[9px] font-bold text-white">오늘</span>}{day.label} <span className="text-[10px] font-mono text-[#64748B]">{day.displayDate}</span></span>
                          {isAdmin && (
                            <button onClick={() => handleOpenCreateModal(day.dateStr, 'WEEKLY')} className="p-0.5 text-[#243B5A] hover:bg-slate-200 rounded"><Plus className="h-3.5 w-3.5" /></button>
                          )}
                        </div>
                        <div className="space-y-1 sm:space-y-2 flex-1 min-w-0">
                          {dayTasks.map((t) => (
                            <div key={t.id} onClick={() => handleOpenTaskDetail(t)} className={`bg-white border rounded-md p-1 sm:p-2 text-[9px] sm:text-xs space-y-1 min-w-0 break-words shadow-2xs cursor-pointer transition-colors ${selectedTaskIds.includes(t.id) ? 'border-[#243B5A] ring-2 ring-[#243B5A]/15' : 'hover:border-[#243B5A]'}`}>
                              <div className="flex justify-between items-center">
                                {isAdmin && <input type="checkbox" checked={selectedTaskIds.includes(t.id)} onChange={(e) => toggleTaskSelection(t.id, e.target.checked)} onClick={(e) => e.stopPropagation()} className="accent-[#243B5A]" />}
                                {t.category && <span className="text-[9px] font-bold text-[#243B5A] bg-blue-50 px-1.5 py-0.2 rounded">{t.category}{t.cargo_hold ? `/${t.cargo_hold}` : ''}</span>}
                                {renderStatusBadge(t)}
                              </div>
                              {renderTaskConsentSummary(t)}
                              <div className="font-bold text-[#1F2937] leading-tight line-clamp-2">{t.title}{renderTaskNewBadge(t)}</div>
                              <div className="text-[8px] sm:text-[10px] text-[#64748B] break-words">{t.assigned_names?.join(', ') || '미지정'}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                {weekDays.map((day) => {
                  const dayTasks = filteredTasks.filter((t) => t.start_date === day.dateStr);
                  return (
                    <div key={day.dateStr} className={`border rounded-xl p-3 ${day.isToday ? 'border-2 border-amber-400 bg-amber-50 shadow-[0_0_0_3px_rgba(251,191,36,0.25)]' : 'bg-white'}`}>
                      <div className="flex items-center justify-between pb-2 mb-2 border-b">
                        <span className={`font-bold text-[9px] sm:text-xs truncate ${day.label.startsWith('토') ? 'text-[#2563EB]' : day.label.startsWith('일') ? 'text-[#DC2626]' : 'text-[#1F2937]'}`}>{day.isToday && <span className="mr-1 rounded bg-amber-500 px-1 py-0.5 text-[9px] font-bold text-white">오늘</span>}{day.label} ({day.displayDate})</span>
                        {isAdmin && (
                          <button onClick={() => handleOpenCreateModal(day.dateStr, 'WEEKLY')} className="flex items-center gap-1 text-xs text-[#243B5A] font-semibold hover:underline"><Plus className="h-3.5 w-3.5" /><span>추가</span></button>
                        )}
                      </div>
                      {dayTasks.length === 0 ? (
                        <div className="text-xs text-[#64748B] py-1">등록된 일정이 없습니다.</div>
                      ) : (
                        <div className="space-y-2">
                          {dayTasks.map((t) => (
                            <div key={t.id} onClick={() => handleOpenTaskDetail(t)} className={`flex items-center justify-between bg-white border rounded-lg p-2.5 text-xs cursor-pointer transition-colors ${selectedTaskIds.includes(t.id) ? 'border-[#243B5A] ring-2 ring-[#243B5A]/15' : 'hover:border-[#243B5A]'}`}>
                              <div className="space-y-1">
                                <div className="flex items-center space-x-2">
                                  {isAdmin && <input type="checkbox" checked={selectedTaskIds.includes(t.id)} onChange={(e) => toggleTaskSelection(t.id, e.target.checked)} onClick={(e) => e.stopPropagation()} className="accent-[#243B5A]" />}
                                  {t.category && <span className="text-[10px] font-bold text-[#243B5A] bg-blue-50 px-1.5 py-0.5 rounded">{t.category}{t.cargo_hold ? `/${t.cargo_hold}` : ''}</span>}
                                  <div className="font-bold text-[#1F2937]">{t.title}{renderTaskNewBadge(t)}</div>
                                  {renderStatusBadge(t)}
                                </div>
                                {renderTaskConsentSummary(t)}
                                <div className="text-[11px] text-[#64748B]">인원: {t.assigned_names?.join(', ') || '미지정'}</div>
                              </div>
                              <Eye className="h-4 w-4 text-[#64748B]" />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <>
          <div className="md:hidden space-y-2">
            {filteredTasks.length === 0 ? (
              <div className="rounded-xl border bg-white py-10 text-center text-xs text-[#64748B]">등록된 CABIN 편성이 없습니다.</div>
            ) : filteredTasks.map((t) => {
              return (
                <div key={`cabin-mobile-${t.id}`} className={`rounded-xl border bg-white p-3 shadow-2xs transition-colors ${selectedTaskIds.includes(t.id) ? 'border-[#243B5A] ring-2 ring-[#243B5A]/15' : 'border-[#E2E5E9] hover:border-[#243B5A]'}`} onClick={() => handleOpenTaskDetail(t)}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="mb-1 flex flex-wrap items-center gap-1 text-[11px]">
                        <span className="font-bold text-[#243B5A]">{t.category || '호선 미지정'}</span>
                        {t.cargo_hold && <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-semibold text-indigo-700">{t.cargo_hold}</span>}
                        <span className="font-mono text-[#64748B]">{formatToShortDate(t.start_date)}{t.end_date && t.end_date !== t.start_date ? ` ~ ${formatToShortDate(t.end_date)}` : ''}</span>
                      </div>
                      <div className="break-words text-sm font-bold text-[#1F2937]">{t.title}{renderTaskNewBadge(t)}</div>
                    </div>
                    {isAdmin && <input type="checkbox" checked={selectedTaskIds.includes(t.id)} onClick={(e) => e.stopPropagation()} onChange={(e) => toggleTaskSelection(t.id, e.target.checked)} className="mt-1 accent-[#243B5A]" aria-label="CABIN 업무 선택" />}
                  </div>
                  <div className="mt-2" onClick={(e) => e.stopPropagation()}>{renderStatusBadge(t)}</div>
                  {renderTaskConsentSummary(t)}
                  <div className="mt-3 space-y-2 border-t border-slate-100 pt-2" onClick={(e) => e.stopPropagation()}>
                    <div>
                      <div className="mb-1 text-[10px] font-bold text-[#64748B]">{t.shift_type === '3교대' ? 'Day 인원' : '주간 인원'} ({t.day_workers?.length || 0}명) {t.shift_type === '3교대' ? '· 06:00~14:00' : ''}</div>
                      {t.day_workers?.length ? <div className="flex flex-wrap gap-1.5">{t.day_workers.map((name) => <button key={`${t.id}-day-${name}`} type="button" onClick={() => handleCallWorker(name)} className="inline-flex items-center gap-1 rounded-full border border-blue-100 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-[#243B5A] hover:bg-blue-100 transition-colors"><span>📞</span><span>{name}</span></button>)}</div> : <div className="text-xs text-[#94A3B8]">미지정</div>}
                    </div>
                    {t.shift_type === '3교대' && (
                      <div>
                        <div className="mb-1 text-[10px] font-bold text-[#64748B]">Evening 인원 ({t.evening_workers?.length || 0}명) · 14:00~22:00</div>
                        {t.evening_workers?.length ? <div className="flex flex-wrap gap-1.5">{t.evening_workers.map((name) => <button key={`${t.id}-evening-${name}`} type="button" onClick={() => handleCallWorker(name)} className="inline-flex items-center gap-1 rounded-full border border-amber-100 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-[#243B5A] hover:bg-amber-100 transition-colors"><span>📞</span><span>{name}</span></button>)}</div> : <div className="text-xs text-[#94A3B8]">미지정</div>}
                      </div>
                    )}
                    <div>
                      <div className="mb-1 text-[10px] font-bold text-[#64748B]">{t.shift_type === '3교대' ? 'Night 인원' : '야간 인원'} ({t.night_workers?.length || 0}명) {t.shift_type === '3교대' ? '· 22:00~06:00' : ''}</div>
                      {t.night_workers?.length ? <div className="flex flex-wrap gap-1.5">{t.night_workers.map((name) => <button key={`${t.id}-night-${name}`} type="button" onClick={() => handleCallWorker(name)} className="inline-flex items-center gap-1 rounded-full border border-violet-100 bg-violet-50 px-2.5 py-1.5 text-xs font-semibold text-[#243B5A] hover:bg-violet-100 transition-colors"><span>📞</span><span>{name}</span></button>)}</div> : <div className="text-xs text-[#94A3B8]">미지정</div>}
                    </div>
                    {!t.day_workers?.length && !t.evening_workers?.length && !t.night_workers?.length && <div className="text-xs text-[#94A3B8]">등록된 인원이 없습니다.</div>}
                  </div>
                  {isAdmin && <div className="mt-3 flex justify-end gap-2 border-t border-slate-100 pt-2" onClick={(e) => e.stopPropagation()}><button type="button" onClick={() => handleOpenTaskEdit(t)} className="rounded border px-2.5 py-1.5 text-xs font-semibold text-[#243B5A] hover:bg-[#F5F6F8]"><Pencil className="mr-1 inline h-3 w-3" />수정</button><button type="button" onClick={() => handleDeleteTask(t.id)} className="rounded border border-red-200 px-2.5 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50"><Trash2 className="mr-1 inline h-3 w-3" />삭제</button></div>}
                </div>
              );
            })}
          </div>

          <div className="hidden md:block w-full rounded-xl border bg-white shadow-2xs overflow-hidden">
            <table className="w-full text-left border-collapse text-[11px] sm:text-xs table-fixed">
              <thead>
                <tr className="bg-[#243B5A] text-white">
                  {isAdmin && (
                    <th className="p-1.5 w-6 text-center">
                      <input type="checkbox" checked={filteredTasks.length > 0 && filteredTasks.every((task) => selectedTaskIds.includes(task.id))} onChange={(e) => handleSelectAllVisible(e.target.checked)} className="accent-white cursor-pointer" />
                    </th>
                  )}
                  <th className="p-1.5 font-bold w-[12%]">호선</th>
                  <th className="p-1.5 font-bold w-[9%]">화물창</th>
                  <th className="p-1.5 font-bold w-[17%]">근무명</th>
                  <th className="p-1.5 font-bold w-[22%]">주간 근무자</th>
                  <th className="p-1.5 font-bold w-[22%]">야간 근무자</th>
                  <th className="p-1.5 font-bold w-[10%]">상태</th>
                  <th className="p-1.5 font-bold text-right w-[8%]">관리</th>
                </tr>
              </thead>
              <tbody>
                {filteredTasks.length === 0 ? (
                  <tr>
                    <td colSpan={isAdmin ? 8 : 7} className="text-center py-12 text-[#64748B]">
                      등록된 CABIN 편성이 없습니다.
                    </td>
                  </tr>
                ) : (
                  filteredTasks.map((t) => (
                    <tr key={t.id} className={`${selectedTaskIds.includes(t.id) ? 'bg-blue-50' : 'hover:bg-slate-50'} transition cursor-pointer`} onClick={() => handleOpenTaskDetail(t)}>
                      {isAdmin && (
                        <td className="p-1.5 text-center" onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" checked={selectedTaskIds.includes(t.id)} onChange={(e) => toggleTaskSelection(t.id, e.target.checked)} className="accent-[#243B5A]" />
                        </td>
                      )}
                      <td className="p-1.5 font-bold text-[#243B5A] truncate" title={t.category || '-'}>{t.category || '-'}</td>
                      <td className="p-1.5 font-semibold text-indigo-700 truncate" title={t.cargo_hold || '-'}>{t.cargo_hold || '-'}</td>
                      <td className="p-1.5 font-bold text-[#1F2937] break-words" title={t.title}>{t.title}{renderTaskNewBadge(t)}</td>
                      <td className="p-1.5 align-top" onClick={(e) => e.stopPropagation()}>
                        <div className="mb-1 text-[10px] font-bold text-[#64748B]">{t.shift_type === '3교대' ? 'Day' : '주간'} ({t.day_workers?.length || 0}명) {t.shift_type === '3교대' ? '06:00~14:00' : ''}</div>
                        {t.day_workers?.length ? <div className="flex flex-wrap gap-1">{t.day_workers.map((name) => <button key={`${t.id}-desktop-day-${name}`} type="button" onClick={() => handleCallWorker(name)} className="rounded-full border border-blue-100 bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-[#243B5A] hover:bg-blue-100 transition-colors" title={`${name} 전화 연결`}>📞 {name}</button>)}</div> : <span className="text-[10px] text-[#94A3B8]">미지정</span>}
                        {t.shift_type === '3교대' && <div className="mt-2"><div className="mb-1 text-[10px] font-bold text-[#64748B]">Evening ({t.evening_workers?.length || 0}명) · 14:00~22:00</div>{t.evening_workers?.length ? <div className="flex flex-wrap gap-1">{t.evening_workers.map((name) => <button key={`${t.id}-desktop-evening-${name}`} type="button" onClick={() => handleCallWorker(name)} className="rounded-full border border-amber-100 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-[#243B5A] hover:bg-amber-100 transition-colors">📞 {name}</button>)}</div> : <span className="text-[10px] text-[#94A3B8]">미지정</span>}</div>}
                      </td>
                      <td className="p-1.5 align-top" onClick={(e) => e.stopPropagation()}>
                        <div className="mb-1 text-[10px] font-bold text-[#64748B]">{t.shift_type === '3교대' ? 'Night' : '야간'} ({t.night_workers?.length || 0}명) {t.shift_type === '3교대' ? '22:00~06:00' : ''}</div>
                        {t.night_workers?.length ? <div className="flex flex-wrap gap-1">{t.night_workers.map((name) => <button key={`${t.id}-desktop-night-${name}`} type="button" onClick={() => handleCallWorker(name)} className="rounded-full border border-violet-100 bg-violet-50 px-1.5 py-0.5 text-[10px] font-semibold text-[#243B5A] hover:bg-violet-100 transition-colors" title={`${name} 전화 연결`}>📞 {name}</button>)}</div> : <span className="text-[10px] text-[#94A3B8]">미지정</span>}
                      </td>
                      <td className="p-1.5 text-center" onClick={(e) => e.stopPropagation()}>
                        {renderStatusBadge(t)}
                        {renderTaskConsentSummary(t)}
                      </td>
                      <td className="p-1.5 text-right" onClick={(e) => e.stopPropagation()}>
                        {isAdmin && (
                          <div className="flex items-center justify-end gap-0.5">
                            <button onClick={() => handleOpenTaskEdit(t)} className="p-0.5 text-[#243B5A] hover:bg-slate-200 rounded"><Pencil className="h-3 w-3" /></button>
                            <button onClick={() => handleDeleteTask(t.id)} className="p-0.5 text-red-600 hover:bg-slate-200 rounded"><Trash2 className="h-3 w-3" /></button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          </>
        )}

          </>
        )}

        {isWeeklyImportModalOpen && isAdmin && (
          <div className="fixed inset-0 z-60 flex items-center justify-center bg-slate-900/25 p-4">
            <div className="bg-white rounded-2xl max-w-lg w-full p-4 sm:p-5 shadow-[0_12px_32px_rgba(15,23,42,0.18)] space-y-4 border border-[#E2E5E9] max-h-[85vh] overflow-y-auto">
              <div className="flex items-center justify-between border-b border-[#E2E5E9] pb-3">
                <h3 className="text-sm font-bold text-[#243B5A]">주간업무에서 일일업무로 불러오기</h3>
                <button onClick={() => setIsWeeklyImportModalOpen(false)} className="p-1 text-[#64748B] hover:bg-[#F5F6F8] rounded-lg"><X className="h-4 w-4" /></button>
              </div>

              <div className="space-y-1.5">
                <CalendarDatePicker
                  label="불러올 일자 선택 (해당일)"
                  value={importTargetDate}
                  onChange={(date) => {
                    if (date) {
                      setImportTargetDate(date);
                      setSelectedWeeklyIdsToImport([]);
                    }
                  }}
                />
                <p className="text-[10px] text-[#64748B]">선택한 날짜에 해당하는 주간업무 항목들을 일일업무로 등록합니다.</p>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#64748B]">
                  선택 {selectedWeeklyIdsToImport.filter(id => tasks.some(t => t.id === id && t.task_type === 'WEEKLY' && t.start_date === importTargetDate)).length}개
                  / 전체 {tasks.filter(t => t.task_type === 'WEEKLY' && t.start_date === importTargetDate).length}개
                </span>
                {tasks.some(t => t.task_type === 'WEEKLY' && t.start_date === importTargetDate) && (
                  <button
                    type="button"
                    onClick={() => {
                      const availableIds = tasks.filter(t => t.task_type === 'WEEKLY' && t.start_date === importTargetDate).map(t => t.id);
                      const allSelected = availableIds.length > 0 && availableIds.every(id => selectedWeeklyIdsToImport.includes(id));
                      setSelectedWeeklyIdsToImport(prev => allSelected ? prev.filter(id => !availableIds.includes(id)) : Array.from(new Set([...prev, ...availableIds])));
                    }}
                    className="px-3 py-1.5 border border-[#243B5A] rounded-lg text-xs font-semibold text-[#243B5A] hover:bg-blue-50 transition-colors"
                  >
                    {tasks.filter(t => t.task_type === 'WEEKLY' && t.start_date === importTargetDate).every(t => selectedWeeklyIdsToImport.includes(t.id)) ? '전체 해제' : '전체 선택'}
                  </button>
                )}
              </div>

              <div className="max-h-60 overflow-y-auto space-y-2 border border-[#E2E5E9] p-2 rounded-xl bg-[#F5F6F8]">
                {tasks.filter(t => t.task_type === 'WEEKLY' && t.start_date === importTargetDate).length === 0 ? (
                  <div className="text-center py-6 text-xs text-[#64748B]">선택한 일자({importTargetDate})에 등록된 주간업무가 없습니다.</div>
                ) : (
                  tasks.filter(t => t.task_type === 'WEEKLY' && t.start_date === importTargetDate).map(wt => (
                    <label key={wt.id} className="flex items-center justify-between p-2 bg-white rounded-lg border border-[#E2E5E9] text-xs hover:border-[#243B5A] cursor-pointer transition-colors">
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={selectedWeeklyIdsToImport.includes(wt.id)}
                          onChange={(e) => {
                            if (e.target.checked) setSelectedWeeklyIdsToImport([...selectedWeeklyIdsToImport, wt.id]);
                            else setSelectedWeeklyIdsToImport(selectedWeeklyIdsToImport.filter(id => id !== wt.id));
                          }}
                          className="accent-[#243B5A]"
                        />
                        <div>
                          <div className="font-bold text-[#1F2937]">{wt.title}</div>
                          <div className="text-[10px] text-[#64748B]">{wt.start_date} {wt.category ? `[${wt.category}]` : ''}</div>
                        </div>
                      </div>
                    </label>
                  ))
                )}
              </div>

              <div className="flex justify-end space-x-2 pt-2 border-t border-[#E2E5E9] text-xs">
                <button onClick={() => setIsWeeklyImportModalOpen(false)} className="px-3 py-1.5 border border-[#E2E5E9] rounded-lg font-semibold hover:bg-[#F5F6F8]">취소</button>
                <button onClick={handleImportWeeklyToDaily} className="px-4 py-1.5 bg-[#243B5A] text-white font-semibold rounded-lg hover:bg-[#1B2F49] transition-colors">선택 업무 일일등록</button>
              </div>
            </div>
          </div>
        )}

        {isAdmin && (
          <TaskTrashModal
            open={isTrashOpen}
            onClose={() => setIsTrashOpen(false)}
            onRestored={(row) => { void applySavedTasks([row]); }}
          />
        )}

        {isAdmin && isPendingTransferOpen && (
          <TransferPendingModal onClose={() => setIsPendingTransferOpen(false)} onForwarded={(rows) => { void applySavedTasks(rows); }} />
        )}

        {transferPrompt && isModalOpen && (
          <TransferIncludeDialog items={transferPrompt} onInclude={handleTransferInclude} onSkip={handleTransferSkip} />
        )}

        {pastRemarkEdit && (
          <div className="fixed inset-0 z-[110] flex items-end justify-center bg-slate-900/40 sm:items-center sm:p-4" onClick={() => !pastRemarkSaving && setPastRemarkEdit(null)}>
            <div className="w-full max-w-lg space-y-3 rounded-t-2xl border border-[#E2E5E9] bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-xl sm:rounded-2xl" onClick={(event) => event.stopPropagation()}>
              <div className="flex items-center justify-between border-b border-[#E2E5E9] pb-2">
                <h3 className="text-sm font-bold text-[#243B5A]">비고 수정</h3>
                <button type="button" onClick={() => setPastRemarkEdit(null)} className="p-1 text-[#64748B] hover:bg-[#F5F6F8] rounded-lg"><X className="h-4 w-4" /></button>
              </div>
              <div className="text-xs text-[#475569]"><span className="font-bold text-[#1F2937]">{pastRemarkEdit.task.title}</span> · {formatToShortDate(pastRemarkEdit.task.start_date)}</div>
              <textarea
                autoFocus
                value={pastRemarkEdit.text}
                onChange={(event) => setPastRemarkEdit({ ...pastRemarkEdit, text: event.target.value })}
                rows={5}
                placeholder="비고 입력"
                className="w-full rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-3 py-2 text-sm text-[#1F2937] outline-none focus:border-[#243B5A] focus:bg-white"
              />
              <RemarkTransferPicker
                key={pastRemarkEdit.task.id}
                sourceTitle={pastRemarkEdit.task.title}
                source={pastRemarkEdit.task}
                onChange={(draft) => { remarkTransferRef.current = draft; }}
              />
              <div className="flex gap-2">
                <button type="button" disabled={pastRemarkSaving} onClick={() => setPastRemarkEdit(null)} className="h-11 flex-1 rounded-lg border border-[#E2E5E9] text-sm font-semibold hover:bg-[#F5F6F8] disabled:opacity-50">취소</button>
                <button type="button" disabled={pastRemarkSaving} onClick={() => void savePastRemarks()} className="h-11 flex-[2] rounded-lg bg-[#243B5A] text-sm font-bold text-white hover:bg-[#1B2F49] disabled:opacity-50">{pastRemarkSaving ? '저장 중...' : '저장'}</button>
              </div>
            </div>
          </div>
        )}

        <DialogCard
          open={customAlert.open}
          title={customAlert.title}
          message={customAlert.message}
          kind={customAlert.type === 'info' || !customAlert.type ? 'alert' : 'confirm'}
          danger={customAlert.type === 'confirm' || customAlert.type === 'monthlyDelete'}
          extraAction={customAlert.type === 'monthlyDelete' && customAlert.onDownload ? { label: '내려받기', onClick: customAlert.onDownload } : undefined}
          onClose={() => setCustomAlert(prev => ({ ...prev, open: false }))}
          onConfirm={() => { const confirmAction = customAlert.onConfirm; setCustomAlert(prev => ({ ...prev, open: false })); if (confirmAction) confirmAction(); }}
        />

        {isAlertOpen && (
          <TopLayer><div className="fixed inset-0 z-[2147483000] flex items-center justify-center bg-slate-900/25 p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-4 sm:p-5 shadow-[0_12px_32px_rgba(15,23,42,0.18)] space-y-4 border border-[#E2E5E9]">
              <div className="flex items-center justify-between border-b border-[#E2E5E9] pb-3">
                <div className="flex items-center space-x-2 text-[#243B5A]">
                  <Bell className="h-5 w-5 text-amber-500 animate-bounce" />
                  <h3 className="text-sm font-bold">배정된 미완료 알림 안내</h3>
                </div>
                <button onClick={() => setIsAlertOpen(false)} className="p-1 text-[#64748B] hover:bg-[#F5F6F8] rounded-lg"><X className="h-4 w-4" /></button>
              </div>
              <p className="text-xs text-[#64748B]">현재 미완료 상태인 업무가 총 <span className="font-bold text-red-600">{myAssignedTasks.length}건</span> 있습니다.</p>
              <div className="max-h-48 overflow-y-auto space-y-2 pr-1">
                {myAssignedTasks.length === 0 ? (
                  <div className="text-center py-6 text-xs text-[#64748B]">미완료된 업무가 없습니다!</div>
                ) : (
                  myAssignedTasks.map((t) => (
                    <div key={t.id} className="p-2.5 bg-[#F5F6F8] rounded-lg text-xs space-y-1 border border-[#E2E5E9] flex items-center justify-between">
                      <div>
                        <div className="mb-0.5">
                          <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${t.task_type === 'CABIN' ? 'bg-violet-50 text-violet-700' : t.task_type === 'WEEKLY' ? 'bg-indigo-50 text-indigo-700' : 'bg-blue-50 text-blue-700'}`}>
                            {t.task_type === 'CABIN'
                              ? `CABIN ${[
                                  (t.day_workers || []).some(name => name.trim().toLowerCase() === String(currentUser?.name || '').trim().toLowerCase()) ? '주간' : '',
                                  (t.night_workers || []).some(name => name.trim().toLowerCase() === String(currentUser?.name || '').trim().toLowerCase()) ? '야간' : ''
                                ].filter(Boolean).join('·') || '근무'}`
                              : t.task_type === 'WEEKLY' ? '주간업무' : '일일업무'}
                          </span>
                        </div>
                        <div className="font-bold text-[#1F2937]">{t.title}{renderTaskNewBadge(t)}</div>
                        <div className="text-[11px] text-[#64748B] font-mono">{t.start_date}{t.end_date && t.end_date !== t.start_date ? ` ~ ${t.end_date}` : ''}{t.time_slot ? ` (${formatShortTimeSlot(t.time_slot)})` : ''}</div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {t.task_type === 'DAILY' && t.qr_scan_enabled === true && t.status !== 'COMPLETED' && canModifyTaskStatus(t) && (
                          <button
                            type="button"
                            onClick={() => {
                              setQrTargetTask(t);
                              setIsQrModalOpen(true);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2 py-1.5 text-[10px] font-bold text-white hover:bg-blue-700 whitespace-nowrap"
                          >
                            <Camera className="h-3 w-3" />
                            QR 스캔
                          </button>
                        )}
                        {renderStatusBadge(t)}
                      </div>
                    </div>
                  ))
                )}
              </div>
              <div className="flex justify-end pt-3 border-t border-[#E2E5E9] text-xs">
                <button onClick={() => setIsAlertOpen(false)} className="px-4 py-1.5 bg-[#243B5A] text-white rounded-lg font-semibold hover:bg-[#1B2F49] transition-colors">닫기</button>
              </div>
            </div>
          </div></TopLayer>
        )}

        {statusChangeModal.open && statusChangeModal.task && (() => {
          const isAllowedUser = canModifyTaskStatus(statusChangeModal.task);
const isCompletedNightTask =
  statusChangeModal.task.task_type === 'DAILY_OTHER' &&
  statusChangeModal.task.status === 'COMPLETED';

const isAssignedNightWorker = (statusChangeModal.task.assigned_names || [])
  .some(name =>
    name.trim().toLowerCase() === (currentUser?.name || '').trim().toLowerCase()
  );

const canEditRemarks =
  isAllowedUser ||
  (isCompletedNightTask && (isAdmin || isAssignedNightWorker));

const canChangeStatus =
  isAllowedUser && statusChangeModal.task.status !== 'COMPLETED';
          return (
            <div className="fixed inset-0 z-[65] flex items-center justify-center bg-slate-900/25 p-4">
              <div className="bg-white rounded-2xl max-w-md w-full p-4 sm:p-5 shadow-[0_12px_32px_rgba(15,23,42,0.18)] space-y-4 border border-[#E2E5E9]">
                <div className="flex items-center justify-between border-b border-[#E2E5E9] pb-3">
                  <div className="flex items-center space-x-2">
                    <FileText className="h-5 w-5 text-[#243B5A]" />
                    <h3 className="text-sm font-bold text-[#1F2937]">상세보기 및 상태 변경</h3>
                  </div>
                  <button onClick={handleCloseStatusChangeModal} className="p-1 text-[#64748B] hover:bg-[#F5F6F8] rounded-lg"><X className="h-4 w-4" /></button>
                </div>

                <div className="space-y-3 text-xs">
                  <div className="p-3 bg-[#F5F6F8] rounded-lg border border-[#E2E5E9] space-y-2">
                    <div className="font-bold text-sm text-[#1F2937]">{statusChangeModal.task.title}</div>
                    <div className="text-[#64748B] font-mono">
                      일시: {statusChangeModal.task.start_date} {statusChangeModal.task.time_slot ? `(${formatShortTimeSlot(statusChangeModal.task.time_slot)})` : ''}
                    </div>
                    {statusChangeModal.task.category && <div className="text-[#64748B]">호선/화물창: {statusChangeModal.task.category} {statusChangeModal.task.cargo_hold ? `(${statusChangeModal.task.cargo_hold})` : ''}</div>}
                    {statusChangeModal.task.description && <div className="whitespace-pre-wrap break-words border-t border-[#E2E5E9] pt-2 text-[#1F2937]"><span className="font-bold text-[#243B5A]">업무 내용: </span>{statusChangeModal.task.description}</div>}
                    <div className="text-[#64748B]">담당자: {(statusChangeModal.task.assigned_names || []).join(', ') || '미배정'}</div>
                  </div>

                  {<div>
                    <label className="block text-xs font-bold text-[#1F2937] mb-1.5">상태 선택(전인원)</label>
                    <div className="grid grid-cols-3 gap-2">
                      <button type="button" disabled={!canChangeStatus} onClick={() => setStatusChangeModal({ ...statusChangeModal, targetStatus: 'PENDING' })} className={`py-2 rounded-lg text-xs font-bold border flex items-center justify-center gap-1 transition-colors ${statusChangeModal.targetStatus === 'PENDING' ? 'bg-amber-500 text-white border-amber-600' : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'}`}>대기</button>
                      <button type="button" disabled={!canChangeStatus} onClick={() => {
                        setStatusChangeModal({ ...statusChangeModal, targetStatus: 'IN_PROGRESS' });
                        if (statusChangeModal.task?.task_type === 'DAILY' && statusChangeModal.task?.status === 'PENDING') {
                          setStatusSafetyChecks([]);
                          setStatusSafetyModal('START');
                        }
                      }} className={`py-2 rounded-lg text-xs font-bold border flex items-center justify-center gap-1 transition-colors ${statusChangeModal.targetStatus === 'IN_PROGRESS' ? 'bg-emerald-600 text-white border-emerald-700' : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'}`}>진행중</button>
                      <button type="button" disabled={!canChangeStatus} onClick={() => {
                        setStatusChangeModal({ ...statusChangeModal, targetStatus: 'COMPLETED' });
                        if (statusChangeModal.task?.task_type === 'DAILY' && statusChangeModal.task?.status === 'IN_PROGRESS') {
                          setStatusSafetyChecks([]);
                          setStatusSafetyModal('FINISH');
                        }
                      }} className={`py-2 rounded-lg text-xs font-bold border flex items-center justify-center gap-1 transition-colors ${statusChangeModal.targetStatus === 'COMPLETED' ? 'bg-slate-700 text-white border-slate-800' : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200'}`}>완료</button>
                    </div>
                    {statusChangeModal.task.require_all_assignees_consent === true &&
                      statusChangeModal.targetStatus !== statusChangeModal.task.status && (() => {
                        const participants = getTaskParticipants(statusChangeModal.task);
                        const consentedIds = new Set(taskStatusConsents
                          .filter(row => row.target_status === statusChangeModal.targetStatus)
                          .map(row => row.user_id));
                        const agreedCount = participants.filter(person => consentedIds.has(person.userId)).length;
                        return (
                          <div className="mt-2 rounded-xl border border-[#E2E5E9] bg-[#FCFCFD] p-3 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] font-bold text-[#243B5A]">
                                {statusChangeModal.targetStatus === 'PENDING' ? '대기' : statusChangeModal.targetStatus === 'IN_PROGRESS' ? '진행중' : '완료'} 변경 동의 현황
                              </span>
                              <span className="text-[11px] font-bold text-[#243B5A]">{agreedCount}/{participants.length}명 동의</span>
                            </div>
                            <div className="h-1.5 overflow-hidden rounded-full bg-slate-200">
                              <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${participants.length ? agreedCount / participants.length * 100 : 0}%` }} />
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {participants.map(person => {
                                const agreed = consentedIds.has(person.userId);
                                return (
                                  <span key={person.userId} className={`rounded-full border px-2 py-1 text-[10px] font-semibold ${agreed ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
                                    {agreed ? '✓' : '○'} {person.name} {agreed ? '동의' : '미동의'}
                                  </span>
                                );
                              })}
                            </div>
                            {participants.length === 0 && <p className="text-[10px] text-red-600">담당자를 먼저 지정해야 합니다.</p>}
                          </div>
                        );
                      })()}
                  </div>}

                  <div>
                    <label className="block text-xs font-bold text-[#1F2937] mb-1">비고란 (최대 10줄 이상 스크롤)</label>
                    <textarea
                      rows={10}
                      disabled={!canEditRemarks}
                      placeholder="비고 사항을 입력해주세요..."
                      value={statusChangeModal.remarks}
                      onChange={(e) => { statusChangeRemarksRef.current = e.target.value; setStatusChangeModal(prev => ({ ...prev, remarks: e.target.value })); }}
                      className={`w-full px-3 py-2 border border-[#E2E5E9] bg-[#F5F6F8] rounded-lg text-xs resize-y max-h-64 outline-none transition-colors ${!isAllowedUser ? 'bg-slate-100 text-slate-500 cursor-not-allowed' : 'focus:border-[#243B5A] focus:bg-white'}`}
                    />
                  </div>

                  {canEditRemarks && (
                    <RemarkTransferPicker
                      key={statusChangeModal.task.id}
                      sourceTitle={statusChangeModal.task.title}
                      source={statusChangeModal.task}
                      onChange={(draft) => { remarkTransferRef.current = draft; }}
                    />
                  )}
                </div>

                <div className="flex justify-end space-x-2 pt-3 border-t border-[#E2E5E9] text-xs">
                  <button onClick={handleCloseStatusChangeModal} className="px-3.5 py-1.5 border border-[#E2E5E9] rounded-lg font-semibold hover:bg-[#F5F6F8]">닫기</button>
                  {canEditRemarks && !(pendingGpsData && statusChangeModal.targetStatus === 'COMPLETED' && !statusChangeModal.remarks.trim()) && <button onClick={handleConfirmStatusChange} className="px-4 py-1.5 bg-[#243B5A] text-white rounded-lg font-semibold hover:bg-[#1B2F49] transition-colors">{pendingGpsData && statusChangeModal.targetStatus === 'COMPLETED' ? '저장 및 닫기' : (statusChangeModal.task.require_all_assignees_consent === true && statusChangeModal.targetStatus !== statusChangeModal.task.status ? '동의하기' : '저장 후 닫기')}</button>}
                </div>
              </div>
            </div>
          );
        })()}

        {statusSafetyModal && (
          <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-900/40 p-4">
            <div role="dialog" aria-modal="true" aria-label="일일업무 안전 확인" className="w-full max-w-lg max-h-[90dvh] overflow-y-auto space-y-4 rounded-2xl border border-[#E2E5E9] bg-white p-4 shadow-2xl">
              <div className="border-b border-[#E2E5E9] pb-3">
                <h3 className="text-sm font-bold text-[#243B5A]">
                  {statusSafetyModal === 'START' ? '작업 시작 전 안전 확인' : '작업 완료 전 확인'}
                </h3>
                <p className="mt-1 text-[11px] text-[#64748B]">
                  사진은 해당 업무 담당자만 등록할 수 있으며, 업무당 전체 최대 9장까지 첨부할 수 있습니다. 관리자 최종 확인 전까지 모든 직원이 확인할 수 있습니다.
                </p>
              </div>

              <div className="space-y-3 text-xs text-[#1F2937]">
                {(statusSafetyModal === 'START'
                  ? ['안전 관련 사진(허가서, 레일거치 신고서)을 안전 관리자에게 전송 확인', '안전벨트 후크 상태 점검 확인', '안전줄 상태 점검 확인', '개인 안전보호구(보안경, 마스크 등) 착용 확인']
                  : ['정리 정돈은 하셨나요?', '사용한 장비 재확인 하셨나요?']
                ).map((item, index) => (
                  <label key={`${statusSafetyModal}-${index}`} className="flex cursor-pointer items-start gap-2 rounded-lg border border-[#E2E5E9] p-3">
                    <input type="checkbox" checked={statusSafetyChecks[index] === true} onChange={event => setStatusSafetyChecks(prev => { const next = [...prev]; next[index] = event.target.checked; return next; })} className="mt-0.5 h-4 w-4 accent-[#243B5A]" />
                    <span>{item}</span>
                  </label>
                ))}
              </div>

              <div className="space-y-2 rounded-xl border border-[#E2E5E9] bg-[#FCFCFD] p-3">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[11px] font-bold text-[#243B5A]">확인 사진 첨부 (최대 9장)</label>
                  <span className="text-[10px] text-[#64748B]">{currentTaskSafetyPhotoCount + statusSafetyPhotoFiles.length}/9장</span>
                </div>
                <p className="text-[10px] text-[#64748B]">사진은 자동으로 크기와 용량을 줄여 저장합니다. 사진 첨부는 선택 사항입니다.</p>
                <div className="flex flex-wrap items-center gap-2">
                  {statusSafetyPhotoFiles.map((file, index) => (
                    <div key={`${file.name}-${index}`} className="relative">
                      <img src={statusSafetyPhotoPreviews[index]} alt={`안전 확인 사진 ${index + 1}`} className="h-16 w-16 rounded-lg border border-[#E2E5E9] object-cover" />
                      <button type="button" onClick={() => {
                        URL.revokeObjectURL(statusSafetyPhotoPreviews[index]);
                        setStatusSafetyPhotoFiles(prev => prev.filter((_, i) => i !== index));
                        setStatusSafetyPhotoPreviews(prev => prev.filter((_, i) => i !== index));
                      }} className="absolute -right-1.5 -top-1.5 rounded-full bg-slate-800 p-1 text-white" aria-label="사진 제거"><X className="h-3 w-3" /></button>
                      <span className="mt-0.5 block max-w-16 truncate text-[9px] text-[#64748B]">{Math.round(file.size / 1024)}KB</span>
                    </div>
                  ))}
                  <label className={`cursor-pointer rounded-lg border border-[#D7DEE8] bg-white px-3 py-2 text-xs font-semibold text-[#243B5A] ${currentTaskSafetyPhotoCount + statusSafetyPhotoFiles.length >= 9 ? 'pointer-events-none opacity-40' : 'hover:bg-[#F5F6F8]'}`}>
                    사진 선택
                    <input type="file" accept="image/*" multiple disabled={currentTaskSafetyPhotoCount + statusSafetyPhotoFiles.length >= 9} className="hidden" onChange={async event => {
                      const input = event.currentTarget;
                      const picked = Array.from(input.files || []);
                      input.value = '';
                      const available = 9 - currentTaskSafetyPhotoCount - statusSafetyPhotoFiles.length;
                      if (picked.length > available) showCustomAlert('사진 개수 제한', `해당 업무의 안전 확인 사진은 전체 최대 9장입니다. ${available}장만 추가할 수 있습니다.`);
                      const filesToAdd = picked.slice(0, Math.max(0, available));
                      if (!filesToAdd.length) return;
                      try {
                        const compressed = await Promise.all(filesToAdd.map(compressDailyWorkPhoto));
                        setStatusSafetyPhotoFiles(prev => [...prev, ...compressed]);
                        setStatusSafetyPhotoPreviews(prev => [...prev, ...compressed.map(file => URL.createObjectURL(file))]);
                      } catch (photoError: any) {
                        showCustomAlert('사진 처리 오류', photoError?.message || '사진을 처리하지 못했습니다.');
                      }
                    }} />
                  </label>
                </div>
              </div>

              <div className="flex justify-end gap-2 border-t border-[#E2E5E9] pt-3">
                <button
                  type="button"
                  onClick={() => {
                    statusSafetyPhotoPreviews.forEach(url => URL.revokeObjectURL(url));
                    setStatusSafetyPhotoFiles([]);
                    setStatusSafetyPhotoPreviews([]);
                    setStatusSafetyModal(null);
                    setStatusSafetyChecks([]);
                    // QR 스캔 후 안전확인을 취소하면 임시 GPS도 함께 폐기
                    setPendingGpsData(null);
                    setStatusChangeModal({ open: false, task: null, targetStatus: 'PENDING', remarks: '' });
                  }}
                  className="rounded-lg border border-[#E2E5E9] px-3 py-2 text-xs font-semibold text-[#475569]"
                >
                  취소
                </button>
                <button
                  type="button"
                  disabled={statusSafetyChecks.filter(Boolean).length !== (statusSafetyModal === 'START' ? 4 : 2)}
                  onClick={async () => {
                    const task = statusChangeModal.task;
                    if (!task || !currentUser?.id || !currentUser?.name) {
                      showCustomAlert('확인 정보 오류', '업무 또는 로그인 사용자 정보를 확인할 수 없습니다.');
                      return;
                    }
                    const isAssigned = getTaskParticipants(task).some(person =>
                      person.name.trim().toLowerCase() === String(currentUser.name).trim().toLowerCase()
                    );
                    if (statusSafetyPhotoFiles.length > 0 && !isAssigned) {
                      showCustomAlert('사진 첨부 제한', '사진은 해당 업무에 배정된 담당자만 첨부할 수 있습니다. 사진을 제거한 뒤 확인을 진행해 주세요.');
                      return;
                    }
                    const checklist = statusSafetyModal === 'START'
                      ? ['안전 관련 사진(허가서, 레일거치 신고서)을 안전 관리자에게 전송 확인', '안전벨트 후크 상태 점검 확인', '안전줄 상태 점검 확인', '개인 안전보호구(보안경, 마스크 등) 착용 확인']
                      : ['정리 정돈은 하셨나요?', '사용한 장비 재확인 하셨나요?'];
                    const uploadedPaths: string[] = [];
                    let saveStage = '사진 업로드';
                    try {
                      await uploadTaskPhotos('safety', task.id, statusSafetyPhotoFiles, uploadedPaths);
                      saveStage = '안전 확인 내역 저장';
                      const { data: savedSafety, error } = await supabase.from('task_safety_confirmations').insert({
                        task_id: task.id,
                        user_id: String(currentUser.id),
                        user_name: currentUser.name,
                        confirmation_type: statusSafetyModal,
                        checked_items: checklist,
                        photo_paths: uploadedPaths,
                      }).select('id, task_id, user_id, user_name, confirmation_type, checked_items, photo_paths, created_at').single();
                      if (error) throw error;

                      statusSafetyPhotoPreviews.forEach(url => URL.revokeObjectURL(url));
                      setStatusSafetyPhotoFiles([]);
                      setStatusSafetyPhotoPreviews([]);
                      statusSafetyConfirmedRef.current = true;
                      setStatusSafetyModal(null);
                      setStatusSafetyChecks([]);
                      // 저장된 안전 확인 내역만 목록에 추가합니다 (업무 전체 재조회 없음).
                      const safetyRow: any = savedSafety;
                      setTaskSafetyConfirmations(prev => [...prev, {
                        ...safetyRow,
                        checked_items: Array.isArray(safetyRow.checked_items) ? safetyRow.checked_items : [],
                        photo_paths: Array.isArray(safetyRow.photo_paths) ? safetyRow.photo_paths : [],
                      }]);
                      // QR 종료 2차 스캔: 안전 확인 후 즉시 완료하지 않고 공용 비고 입력 단계로 이동
                      if (statusSafetyModal === 'FINISH' && pendingGpsData && task.task_type === 'DAILY' && task.status === 'IN_PROGRESS') {
                        setStatusChangeModal({ open: true, task, targetStatus: 'COMPLETED', remarks: task.remarks || '' });
                        statusChangeRemarksRef.current = task.remarks || '';
                      } else {
                        void handleConfirmStatusChange();
                      }
                    } catch (saveError: any) {
                      if (uploadedPaths.length > 0) {
                        await removeTaskPhotos('safety', uploadedPaths);
                      }
                      showCustomAlert(
                        '안전 확인 저장 실패',
                        `[실패 단계: ${saveStage}]\n${saveError?.message || '알 수 없는 오류'}`
                      );
                    }
                  }}
                  className="rounded-lg bg-[#243B5A] px-4 py-2 text-xs font-bold text-white hover:bg-[#1B2F49] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  확인
                </button>
              </div>
            </div>
          </div>
        )}

        {safetyViewerTask && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/70 p-4" onClick={() => setSafetyViewerTask(null)}>
            <div role="dialog" aria-modal="true" aria-label="안전 확인 기록" onClick={event => event.stopPropagation()} className="max-h-[90dvh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-[#E2E5E9] bg-white p-4 shadow-2xl">
              <div className="mb-3 flex items-center justify-between gap-2 border-b border-[#E2E5E9] pb-3">
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-bold text-[#243B5A]">안전 확인 기록</h3>
                  <p className="truncate text-[11px] text-[#64748B]">{safetyViewerTask.title}</p>
                </div>
                <div className="flex items-center gap-2">
                  {taskSafetyConfirmations.some(row => row.task_id === safetyViewerTask.id && row.photo_paths.length > 0) && (
                    <button type="button" onClick={async () => {
                      try {
                        const allRecords = taskSafetyConfirmations.filter(row => row.task_id === safetyViewerTask.id);
                        const zipFiles = allRecords.flatMap(record => record.photo_paths.map((path, index) => {
                          const { data } = supabase.storage.from('daily-work-safety-photos').getPublicUrl(path);
                          return {
                            url: data.publicUrl,
                            name: `${record.confirmation_type === 'START' ? '작업시작' : '작업완료'}_${record.user_name}_${String(index + 1).padStart(2, '0')}.jpg`,
                          };
                        }));
                        await downloadFilesAsZip(zipFiles, `${safetyViewerTask.title}_안전확인_전체사진`);
                      } catch (zipError: any) {
                        showCustomAlert('압축 다운로드 실패', zipError?.message || '사진 압축 파일을 만들지 못했습니다.');
                      }
                    }} className="rounded-lg bg-[#243B5A] px-2.5 py-1.5 text-[10px] font-bold text-white hover:bg-[#1B2F49]">전체 사진 ZIP</button>
                  )}
                  <button type="button" onClick={() => setSafetyViewerTask(null)} className="rounded-lg p-1.5 text-[#64748B] hover:bg-[#F5F6F8]" aria-label="안전 확인 기록 닫기"><X className="h-4 w-4" /></button>
                </div>
              </div>
              <div className="space-y-4">
                {taskSafetyConfirmations.filter(row => row.task_id === safetyViewerTask.id).map(record => (
                  <div key={record.id} className="space-y-3 rounded-xl border border-[#E2E5E9] p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-bold text-[#243B5A]">{record.confirmation_type === 'START' ? '작업 시작 전 안전 확인' : '작업 완료 전 확인'}</p>
                        <p className="mt-1 text-[10px] text-[#64748B]">{record.user_name} · {record.created_at ? new Date(record.created_at).toLocaleString('ko-KR') : ''}</p>
                      </div>
                      {record.photo_paths.length > 0 && (
                        <button type="button" onClick={async () => {
                          try {
                            const zipFiles = record.photo_paths.map((path, index) => {
                              const { data } = supabase.storage.from('daily-work-safety-photos').getPublicUrl(path);
                              return { url: data.publicUrl, name: `safety_${record.confirmation_type.toLowerCase()}_${String(index + 1).padStart(2, '0')}.jpg` };
                            });
                            await downloadFilesAsZip(zipFiles, `${safetyViewerTask.title}_${record.confirmation_type}_사진`);
                          } catch (zipError: any) {
                            showCustomAlert('압축 다운로드 실패', zipError?.message || '사진 압축 파일을 만들지 못했습니다.');
                          }
                        }} className="inline-flex items-center gap-1 rounded-lg border border-[#D7DEE8] bg-white px-2.5 py-1.5 text-[11px] font-bold text-[#243B5A] hover:bg-[#F5F6F8]">
                          <FileText className="h-3.5 w-3.5" />사진 ZIP 다운로드
                        </button>
                      )}
                    </div>
                    <div className="space-y-1">
                      {record.checked_items.map((item, index) => (
                        <p key={`${record.id}-item-${index}`} className="text-[11px] text-[#334155]">✓ {item}</p>
                      ))}
                    </div>
                    {record.photo_paths.length > 0 && (
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {record.photo_paths.map((path, index) => {
                          const { data } = supabase.storage.from('daily-work-safety-photos').getPublicUrl(path);
                          return <a key={path} href={data.publicUrl} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-lg border border-[#E2E5E9] bg-[#F5F6F8]">
                            <img src={data.publicUrl} alt={`안전 확인 사진 ${index + 1}`} loading="lazy" className="h-36 w-full object-cover" />
                          </a>;
                        })}
                      </div>
                    )}
                  </div>
                ))}
                {taskSafetyConfirmations.filter(row => row.task_id === safetyViewerTask.id).length === 0 && (
                  <p className="py-8 text-center text-xs text-[#64748B]">등록된 안전 확인 기록이 없습니다.</p>
                )}
              </div>
            </div>
          </div>
        )}

      {/* 플로팅 액션바: 모달창이 아닐 때만 표시되며, 선택된 업무의 상세내용(비고)을 함께 노출 */}
        {(['WEEKLY', 'DAILY', 'CABIN'].includes(taskTab)) && 
         !isModalOpen && 
         !statusChangeModal.open && 
         !isWeeklyImportModalOpen && 
         !isOffUserModalOpen && 
         !isVesselManagerOpen && 
         !isTeamManagerOpen &&
         selectedTaskIds.some(id => filteredTasks.some(task => task.id === id)) && (() => {
          const selectedVisibleTasks = filteredTasks.filter(task => selectedTaskIds.includes(task.id));
          const singleTask = selectedVisibleTasks.length === 1 ? selectedVisibleTasks[0] : null;

          const getStatusBadge = (status: Task['status']) => {
            const badgeBase = "inline-flex shrink-0 whitespace-nowrap items-center justify-center gap-0.5 rounded-full border px-1.5 py-0.5 text-[10px] leading-none font-bold";
            switch (status) {
              case 'PENDING':
                return <span className={`${badgeBase} border-amber-300 bg-amber-100 text-amber-800`}><AlertCircle className="h-3 w-3 shrink-0" />대기</span>;
              case 'IN_PROGRESS':
                return <span className={`${badgeBase} border-emerald-600 bg-emerald-500 text-white shadow-xs`}><PlayCircle className="h-3 w-3 shrink-0" />진행중</span>;
              case 'COMPLETED':
                return <span className={`${badgeBase} border-slate-300 bg-slate-200 text-slate-700`}><CheckCircle2 className="h-3 w-3 shrink-0" />완료</span>;
              default:
                return null;
            }
          };

          return (
            <div className="fixed bottom-6 left-1/2 z-[50] w-[min(880px,calc(100vw-24px))] -translate-x-1/2 rounded-2xl border border-[#D7DEE8] bg-white p-4 shadow-[0_16px_40px_rgba(15,23,42,0.28)]">
              <div className="flex flex-col gap-3">
                
                {/* 상단: 타이틀, 상태 및 닫기 버튼 */}
                <div className="flex items-center justify-between gap-2 border-b border-[#F1F3F5] pb-2.5">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="flex h-7 min-w-7 shrink-0 items-center justify-center rounded-lg bg-[#243B5A] text-xs font-extrabold text-white">
                      {selectedVisibleTasks.length}
                    </span>
                    <div className="min-w-0 flex-1 truncate text-sm font-bold text-[#243B5A]">
                      {singleTask ? singleTask.title : `${selectedVisibleTasks.length}개 업무 선택됨`}
                    </div>
                    {singleTask && getStatusBadge(singleTask.status)}
                  </div>
                  <button type="button" onClick={() => setSelectedTaskIds([])} className="shrink-0 whitespace-nowrap rounded-lg px-2 py-1 text-[11px] font-bold text-[#64748B] hover:bg-[#F5F6F8] hover:text-[#1F2937] transition-colors">
                    선택 해제 ✕
                  </button>
                </div>

                {/* 중간: 단일 선택 시 상세 내용(비고) 표시 영역 */}
                {singleTask && (
                  <div className="flex flex-col gap-1 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] px-3.5 py-2.5 text-xs">
                    <div className="flex items-center justify-between text-[#64748B]">
                      <span>일시: {singleTask.start_date} {singleTask.time_slot ? `· ${formatShortTimeSlot(singleTask.time_slot)}` : ''}</span>
                      <span>담당자: {singleTask.assigned_names?.join(', ') || '미배정'}</span>
                    </div>
                    {singleTask.description && (
                      <div className="mt-1 text-[#1F2937] font-medium whitespace-pre-wrap break-words">
                        <span className="font-bold text-[#243B5A] mr-1.5">[업무 내용]:</span>
                        {singleTask.description}
                      </div>
                    )}
                    <div className="mt-1 text-[#1F2937] font-medium whitespace-pre-wrap break-words">
                      <span className="font-bold text-[#243B5A] mr-1.5">[비고]:</span>
                      {singleTask.remarks && singleTask.remarks.trim() !== '' ? singleTask.remarks : '등록된 비고가 없습니다.'}
                    </div>
                  </div>
                )}

                {/* 하단: 액션 버튼 그룹 */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="text-xs text-[#64748B]">
                    {singleTask ? '' : '다중 선택 상태입니다.'}
                  </div>
                  {/* 1. 작업자용: QR 스캔 버튼 (일일업무이며 대기/진행중 상태이고, 배정된 당사자이거나 관리자일 때) */}
{singleTask && singleTask.task_type === 'DAILY' && singleTask.qr_scan_enabled === true && singleTask.status !== 'COMPLETED' && canModifyTaskStatus(singleTask) && (
  <button
    type="button"
    onClick={() => {
      setQrTargetTask(singleTask);
      setIsQrModalOpen(true);
    }}
    className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3 py-2 text-xs font-bold text-white shadow-xs hover:bg-blue-700 transition-colors"
  >
    <Camera className="h-4 w-4" />
    <span>QR 스캔 ({singleTask.status === 'PENDING' ? '작업시작' : '작업종료'})</span>
  </button>
)}

{/* 2. 관리자 전용: 위치 보기 버튼 — [비활성화] 다시 쓰려면 아래 주석 블록의 시작/끝 표시만 지우세요.
{singleTask && isAdmin && (
  <button
    type="button"
    onClick={() => {
      setLocationViewModal({ open: true, task: singleTask });
    }}
    className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-bold text-indigo-800 hover:bg-indigo-100 transition-colors"
  >
    <MapPin className="h-4 w-4" />
    <span>위치 보기</span>
  </button>
)}
[비활성화 끝: 위치 보기] */}

                  <div className="flex flex-wrap items-center gap-2">
                    {/* 안전 확인 보기 버튼 — [비활성화] 다시 쓰려면 이 주석의 시작/끝 표시만 지우세요.
                    {singleTask && singleTask.task_type === 'DAILY' && taskSafetyConfirmations.some(row => row.task_id === singleTask.id) && (
                      <button type="button" onClick={() => setSafetyViewerTask(singleTask)} className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-bold text-emerald-800 hover:bg-emerald-100 sm:px-3 sm:py-2 sm:text-xs">
                        <Eye className="h-3.5 w-3.5" />안전 확인 보기 ({taskSafetyConfirmations.filter(row => row.task_id === singleTask.id).length})
                      </button>
                    )}
                    [비활성화 끝: 안전 확인 보기] */}
                    {singleTask && singleTask.task_type === 'DAILY' && (singleTask.photo_paths || []).length > 0 && (
                      <button type="button" onClick={() => setPhotoViewerTask(singleTask)} className="inline-flex items-center gap-1 rounded-lg border border-[#D7DEE8] bg-white px-2.5 py-1.5 text-[11px] font-bold text-[#243B5A] hover:bg-[#F5F6F8] sm:px-3 sm:py-2 sm:text-xs">
                        <Eye className="h-3.5 w-3.5" />사진 보기 ({singleTask.photo_paths?.length})
                      </button>
                    )}
                    {/* 상태 변경 버튼 — [비활성화] 다시 쓰려면 이 주석의 시작/끝 표시만 지우세요.
                    {singleTask && canModifyTaskStatus(singleTask) && (
                      <>
                        <button type="button" onClick={() => setStatusChangeModal({ open: true, task: singleTask, targetStatus: singleTask.status, remarks: singleTask.remarks || '' })} className="inline-flex items-center gap-1 rounded-lg bg-[#243B5A] px-2.5 py-1.5 text-[11px] font-bold text-white shadow-xs transition-colors hover:bg-[#1B2F49] sm:gap-1.5 sm:px-3 sm:py-2 sm:text-xs">
                          <CheckCircle2 className="h-3.5 w-3.5 sm:h-4 sm:w-4" />상태 변경
                        </button>
                        
                      </>
                    )}
                    [비활성화 끝: 상태 변경] */}
                    {singleTask && isAdmin && (singleTask.task_type === 'DAILY' || singleTask.task_type === 'DAILY_OTHER') && singleTask.status === 'COMPLETED' && singleTask.completion_pending_review === true && (
                      <button type="button" onClick={() => handleFinalizeDailyTask(singleTask)} className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white shadow-xs hover:bg-emerald-700 transition-colors">
                        <CheckCircle2 className="h-4 w-4" />관리자 최종 확인
                      </button>
                    )}
                    {singleTask && canManageTask(singleTask) && (
                      <>
                        <button type="button" onClick={() => handleOpenTaskEdit(singleTask)} className="inline-flex items-center gap-1.5 rounded-xl border border-[#D7DEE8] bg-white px-3.5 py-2 text-xs font-bold text-[#243B5A] hover:bg-[#F5F6F8] transition-colors">
                          <Pencil className="h-4 w-4" />수정
                        </button>
                        <button type="button" onClick={() => handleDeleteTask(singleTask.id)} className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-bold text-red-700 hover:bg-red-100 transition-colors">
                          <Trash2 className="h-4 w-4" />삭제
                        </button>
                      </>
                    )}
                    {isAdmin && selectedVisibleTasks.length > 1 && (
                      <button type="button" onClick={handleBulkDeleteTasks} className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-bold text-red-700 hover:bg-red-100 transition-colors">
                        <Trash2 className="h-4 w-4" />일괄 삭제
                      </button>
                    )}
                  </div>
                </div>

              </div>
            </div>
          );
        })()}
        
        {isVesselManagerOpen && isAdmin && (
          <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/25 p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-4 sm:p-5 shadow-[0_12px_32px_rgba(15,23,42,0.18)] space-y-4 border border-[#E2E5E9]">
              <div className="flex items-center justify-between border-b border-[#E2E5E9] pb-3">
                <h3 className="text-sm font-bold text-[#243B5A]">호선 추가 / 수정 / 삭제</h3>
                <button onClick={() => setIsVesselManagerOpen(false)} className="p-1 text-[#64748B] hover:bg-[#F5F6F8] rounded-lg"><X className="h-4 w-4" /></button>
              </div>
              <div className="flex space-x-2">
                <input type="text" placeholder="신규 호선명 입력" value={newVesselName} onChange={(e) => setNewVesselName(e.target.value)} className={inputClass} />
                <button onClick={handleAddVessel} className="px-3 py-1.5 bg-[#243B5A] text-white text-xs font-semibold rounded-lg shrink-0 hover:bg-[#1B2F49] transition-colors">추가</button>
              </div>
              <div className="max-h-56 overflow-y-auto space-y-2 pr-1">
                {vessels.map((v) => (
                  <div key={v.id} className="flex items-center justify-between p-2.5 border border-[#E2E5E9] rounded-lg text-xs">
                    {editingVessel?.id === v.id ? (
                      <input type="text" defaultValue={v.name} onBlur={(e) => handleUpdateVessel(v.id, e.target.value)} className="px-2 py-0.5 border rounded text-xs" autoFocus />
                    ) : (
                      <span className="font-bold text-[#1F2937]">{v.name}</span>
                    )}
                    <div className="flex items-center space-x-1.5">
                      <button onClick={() => setEditingVessel(v)} className="p-1 text-[#64748B] hover:text-[#243B5A]"><Pencil className="h-3.5 w-3.5" /></button>
                      <button onClick={() => handleDeleteVessel(v.id)} className="p-1 text-[#64748B] hover:text-red-600"><Trash2 className="h-3.5 w-3.5" /></button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {isTeamManagerOpen && isAdmin && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/25 p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-4 sm:p-5 shadow-[0_12px_32px_rgba(15,23,42,0.18)] space-y-4 border border-[#E2E5E9] max-h-[85vh] overflow-y-auto">
              <div className="flex items-center justify-between border-b border-[#E2E5E9] pb-3">
                <div className="flex items-center space-x-1.5 text-[#243B5A]">
                  <Layers className="h-4 w-4" />
                  <h3 className="text-sm font-bold">Team 그룹 관리</h3>
                </div>
                <button onClick={() => setIsTeamManagerOpen(false)} className="p-1 text-[#64748B] hover:bg-[#F5F6F8] rounded-lg"><X className="h-4 w-4" /></button>
              </div>

              <div className="space-y-2 bg-[#F5F6F8] p-3 rounded-xl border border-[#E2E5E9]">
                <span className="text-xs font-bold text-[#243B5A]">신규 Team 추가</span>
                <input type="text" placeholder="Team 이름" value={newTeamName} onChange={(e) => setNewTeamName(e.target.value)} className={inputClass} />
                <AppSelect ariaLabel="부서 선택" value={newTeamDept} onChange={(v) => handleSelectDepartmentUsersToNewTeam(v)} placeholder="-- 부서 선택 (인원 자동입력) --" options={[{ value: '', label: '-- 부서 선택 (인원 자동입력) --' }, ...departments.map((dept) => ({ value: dept, label: dept }))]} className={inputClass} />
                <input type="text" placeholder="구성원 이름 (쉼표 구분)" value={newTeamMembersText} onChange={(e) => setNewTeamMembersText(e.target.value)} className={inputClass} />
                <button onClick={handleAddTeam} className="w-full py-2 bg-[#243B5A] text-white text-xs font-semibold rounded-lg hover:bg-[#1B2F49] transition-colors">Team 생성</button>
              </div>

              <div className="space-y-2">
                <span className="text-xs font-bold text-[#1F2937]">등록된 Team 목록</span>
                <div className="max-h-56 overflow-y-auto space-y-2 pr-1">
                  {presetTeams.map((team) => (
                    <div key={team.id} className="p-2.5 border border-[#E2E5E9] rounded-lg text-xs bg-white flex items-center justify-between">
                      <div>
                        <div className="font-bold text-[#243B5A]">{team.name}</div>
                        <div className="text-[11px] text-[#64748B]">{team.members?.join(', ')}</div>
                      </div>
                      <button onClick={() => handleDeleteTeam(team.id)} className="p-1 text-red-600 hover:bg-red-50 rounded"><Trash2 className="h-3.5 w-3.5" /></button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {isModalOpen && (isAdmin || formData.task_type === 'DAILY_OTHER') && (
          <div className="fixed inset-0 z-[70] flex items-end justify-center bg-slate-900/40 p-0 sm:items-center sm:p-4">
            <div className="bg-white rounded-t-2xl sm:rounded-2xl max-w-lg w-full p-4 sm:p-5 shadow-[0_12px_32px_rgba(15,23,42,0.18)] space-y-4 border border-[#E2E5E9] max-h-[94dvh] sm:max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between border-b border-[#E2E5E9] pb-3">
                <h3 className="text-sm font-bold text-[#243B5A]">
                  {formData.task_type === 'CABIN' ? `CABIN 근무 등록/수정 (${formData.category || '호선미정'})` : '업무 등록/수정'}
                </h3>
                <button onClick={() => setIsModalOpen(false)} className="p-1 text-[#64748B] hover:bg-[#F5F6F8] rounded-lg"><X className="h-4 w-4" /></button>
              </div>

              <form onSubmit={handleSubmitTask} className="space-y-3.5">
                {formData.task_type !== 'DAILY_OTHER' && (
                <div>
                  <label className="block text-[11px] font-semibold mb-1 text-[#1F2937]">구분</label>
                  <div className="grid grid-cols-3 gap-1.5 bg-[#F5F6F8] p-1 rounded-lg border border-[#E2E5E9]">
                    <button type="button" onClick={() => setFormData({ ...formData, task_type: 'DAILY' })} className={`py-1 text-xs font-semibold rounded-md transition-colors ${formData.task_type === 'DAILY' ? 'bg-[#243B5A] text-white shadow-2xs' : 'text-[#64748B]'}`}>일일 업무</button>
                    <button type="button" onClick={() => setFormData({ ...formData, task_type: 'WEEKLY' })} className={`py-1 text-xs font-semibold rounded-md transition-colors ${formData.task_type === 'WEEKLY' ? 'bg-[#243B5A] text-white shadow-2xs' : 'text-[#64748B]'}`}>주간 업무</button>
                    <button type="button" onClick={() => setFormData({ ...formData, task_type: 'CABIN' })} className={`py-1 text-xs font-semibold rounded-md transition-colors ${formData.task_type === 'CABIN' ? 'bg-[#243B5A] text-white shadow-2xs' : 'text-[#64748B]'}`}>CABIN</button>
                  </div>
                </div>
                )}

                {!editingTask && formData.task_type !== 'DAILY_OTHER' && (recentTemplates.length > 0 || hiddenRecentKeys.size > 0) && (
                  <details className="rounded-xl border border-dashed border-[#CBD5E1] bg-[#F8FAFC]">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-[11px] font-bold text-[#243B5A] [&::-webkit-details-marker]:hidden">
                      <span>최근 업무 불러오기 ({recentTemplates.length})</span>
                      <ChevronDown className="h-4 w-4 text-[#64748B]" />
                    </summary>
                    <div className="space-y-2 border-t border-[#E2E5E9] p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <label className="flex cursor-pointer items-center gap-1 text-[11px] font-semibold text-[#64748B]">
                          <input type="checkbox" checked={copyWithWorkers} onChange={(e) => setCopyWithWorkers(e.target.checked)} className="h-3.5 w-3.5 accent-[#243B5A]" />
                          작업자도 복사
                        </label>
                        <button type="button" onClick={() => setEditRecent(v => !v)} className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${editRecent ? 'bg-[#243B5A] text-white' : 'text-[#2563EB] hover:underline'}`}>
                          {editRecent ? '편집 완료' : '목록 편집'}
                        </button>
                      </div>
                      <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
                        {recentTemplates.map(template => (
                          <div key={template.id} className="relative max-w-full">
                            <button
                              type="button"
                              disabled={editRecent}
                              onClick={() => applyTemplate(template)}
                              className={`max-w-full rounded-lg border border-[#E2E5E9] bg-white px-2.5 py-1.5 text-left ${editRecent ? 'pr-8 opacity-80' : 'active:bg-[#F5F6F8]'}`}
                            >
                              <span className="block truncate text-xs font-bold text-[#1F2937]">{template.title}</span>
                              <span className="block truncate text-[10px] text-[#64748B]">{[template.category, template.cargo_hold].filter(Boolean).join(' / ') || '호선·화물창 없음'}</span>
                            </button>
                            {editRecent && (
                              <button type="button" aria-label="목록에서 숨기기" onClick={() => void hideRecent(template)} className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-red-600 hover:bg-red-50"><X className="h-3.5 w-3.5" /></button>
                            )}
                          </div>
                        ))}
                        {recentTemplates.length === 0 && <span className="px-1 text-[11px] text-[#94A3B8]">표시할 업무가 없습니다.</span>}
                      </div>
                      {editRecent && hiddenRecentKeys.size > 0 && (
                        <button type="button" onClick={() => void restoreRecent()} className="text-[11px] font-semibold text-[#2563EB] hover:underline">숨긴 업무 {hiddenRecentKeys.size}개 모두 복원</button>
                      )}
                      <p className="text-[10px] text-[#94A3B8]">누르면 업무명·호선·화물창·시간대·상세 내용이 채워집니다. 날짜는 아래에서 선택하세요.</p>
                    </div>
                  </details>
                )}

                <div className="grid grid-cols-1 gap-3">
                  <div>
                    <div className="flex justify-between items-center mb-1">
                      <label className="block text-[11px] font-semibold text-[#1F2937]">호선</label>
                      {isAdmin && (
                        <div className="flex items-center gap-2">
                          <button type="button" onClick={() => setIsVesselManagerOpen(true)} className="text-[10px] text-red-600 hover:underline font-semibold">호선 삭제/관리</button>
                          <button
                            type="button"
                            onClick={() => setIsQuickVesselInputOpen(!isQuickVesselInputOpen)}
                            className="text-[10px] text-[#2563EB] hover:underline font-semibold"
                          >
                            {isQuickVesselInputOpen ? '닫기' : '+ 호선 추가'}
                          </button>
                        </div>
                      )}
                    </div>

                    {isQuickVesselInputOpen ? (
                      <div className="flex gap-1.5 mb-1">
                        <input
                          type="text"
                          placeholder="신규 호선명 입력"
                          value={quickVesselName}
                          onChange={(e) => setQuickVesselName(e.target.value)}
                          className={inputClass}
                        />
                        <button
                          type="button"
                          onClick={handleQuickAddVessel}
                          className="px-2.5 py-1.5 bg-[#243B5A] text-white text-xs font-semibold rounded-lg shrink-0 hover:bg-[#1B2F49] transition-colors"
                        >
                          등록
                        </button>
                      </div>
                    ) : null}

                    <AppStyledSelect
                      ariaLabel="호선 선택"
                      value={formData.category}
                      onChange={(val) => setFormData({ ...formData, category: val })}
                      options={[{ value: '', label: '호선 선택' }, ...vessels.map(v => ({ value: v.name, label: v.name }))]}
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold mb-1 text-[#1F2937]">화물창</label>
                    <ChipPicker
                      options={cargoHoldChipOptions}
                      value={formData.cargo_hold}
                      onChange={(val) => setFormData({ ...formData, cargo_hold: val })}
                      placeholder="예) TK1"
                      editable={isAdmin}
                      onAddOption={(label) => addChip('cargo_hold', DEFAULT_CARGO_HOLDS, label)}
                      onRemoveOption={(label) => removeChip('cargo_hold', DEFAULT_CARGO_HOLDS, label)}
                    />
                  </div>
                </div>

                {formData.task_type === 'CABIN' ? (
                  <>
                    <div>
                      <label className="block text-[11px] font-semibold mb-1 text-[#1F2937]">근무/점검명</label>
                      <ChipPicker options={titleChipOptions} value={formData.title} onChange={(val) => setFormData({ ...formData, title: val })} placeholder="예) 메인 캐빈 정기 점검" alwaysShowInput allowClear={false} required editable={isAdmin} onAddOption={(label) => addChip(titleKind, titleDefaults, label)} onRemoveOption={(label) => removeChip(titleKind, titleDefaults, label)} />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <CalendarDatePicker
                        label="시작일"
                        value={formData.start_date}
                        onChange={(date) => { if (date) setFormData({ ...formData, start_date: date }); }}
                      />
                      <CalendarDatePicker
                        label="종료일"
                        value={formData.end_date}
                        onChange={(date) => { if (date) setFormData({ ...formData, end_date: date }); }}
                      />
                    </div>
                    <div className="space-y-3 rounded-xl border border-[#E2E5E9] bg-[#FCFCFD] p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E5E9] pb-2">
                        <span className="text-[11px] font-bold text-[#243B5A]">근무 형태</span>
                        <AppSelect ariaLabel="근무 형태" value={cabinShiftType} onChange={(v) => setCabinShiftType(v as '2교대' | '3교대')} options={[{ value: '2교대', label: '2교대 (주간 / 야간)' }, { value: '3교대', label: '3교대 (Day / Evening / Night)' }]} className="rounded-lg border border-[#D7DEE8] bg-white px-3 py-2 text-xs font-semibold text-[#243B5A] focus:outline-none focus:ring-2 focus:ring-[#243B5A]/20" />
                      </div>
                      <div className="space-y-1.5">
                        <label className="block text-[11px] font-semibold text-[#1F2937]">{cabinShiftType === '3교대' ? 'Day 근무자' : '주간 근무자'} ({dayWorkerList.length}명) · {cabinShiftType === '3교대' ? '06:00~14:00' : '주간'}</label>
                        <div className="flex gap-2">
                          <input type="text" placeholder="주간 근무자 이름 입력" value={singleWorkerInput} onChange={(e) => setSingleWorkerInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddWorkerSingle('DAY'); } }} className={inputClass} />
                          <button type="button" onClick={() => handleAddWorkerSingle('DAY')} className="px-3 py-1.5 bg-[#243B5A] text-white text-xs font-semibold rounded-lg hover:bg-[#1B2F49] transition-colors">추가</button>
                        </div>
                        <div className="flex flex-wrap gap-1 pt-1">{dayWorkerList.length ? dayWorkerList.map(name => <span key={`day-${name}`} className="bg-blue-50 text-[#1F2937] border border-blue-100 text-[11px] px-2 py-1 rounded-full flex items-center gap-1">{name}<button type="button" onClick={() => handleRemoveWorker(name, 'DAY')} aria-label={`${name} 주간 근무자 삭제`}><X className="h-3 w-3" /></button></span>) : <span className="text-[11px] text-[#64748B]">주간 근무자가 지정되지 않았습니다.</span>}</div>
                      </div>
                      {cabinShiftType === '3교대' && (
                        <div className="space-y-1.5">
                          <label className="block text-[11px] font-semibold text-[#1F2937]">Evening 근무자 ({eveningWorkerList.length}명) · 14:00~22:00</label>
                          <div className="flex gap-2">
                            <input type="text" placeholder="Evening 근무자 이름 입력" value={singleWorkerInput} onChange={(e) => setSingleWorkerInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddWorkerSingle('EVENING'); } }} className={inputClass} />
                            <button type="button" onClick={() => handleAddWorkerSingle('EVENING')} className="px-3 py-1.5 bg-amber-600 text-white text-xs font-semibold rounded-lg hover:bg-amber-700 transition-colors">추가</button>
                          </div>
                          <div className="flex flex-wrap gap-1 pt-1">{eveningWorkerList.length ? eveningWorkerList.map(name => <span key={`evening-${name}`} className="bg-amber-50 text-[#1F2937] border border-amber-100 text-[11px] px-2 py-1 rounded-full flex items-center gap-1">{name}<button type="button" onClick={() => handleRemoveWorker(name, 'EVENING')} aria-label={`${name} Evening 근무자 삭제`}><X className="h-3 w-3" /></button></span>) : <span className="text-[11px] text-[#64748B]">Evening 근무자가 지정되지 않았습니다.</span>}</div>
                        </div>
                      )}
                      <div className="space-y-1.5">
                        <label className="block text-[11px] font-semibold text-[#1F2937]">{cabinShiftType === '3교대' ? 'Night 근무자' : '야간 근무자'} ({nightWorkerList.length}명) · {cabinShiftType === '3교대' ? '22:00~06:00' : '야간'}</label>
                        <div className="flex gap-2">
                          <input type="text" placeholder="야간 근무자 이름 입력" value={singleWorkerInput} onChange={(e) => setSingleWorkerInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddWorkerSingle('NIGHT'); } }} className={inputClass} />
                          <button type="button" onClick={() => handleAddWorkerSingle('NIGHT')} className="px-3 py-1.5 bg-violet-700 text-white text-xs font-semibold rounded-lg hover:bg-violet-800 transition-colors">추가</button>
                        </div>
                        <div className="flex flex-wrap gap-1 pt-1">{nightWorkerList.length ? nightWorkerList.map(name => <span key={`night-${name}`} className="bg-violet-50 text-[#1F2937] border border-violet-100 text-[11px] px-2 py-1 rounded-full flex items-center gap-1">{name}<button type="button" onClick={() => handleRemoveWorker(name, 'NIGHT')} aria-label={`${name} 야간 근무자 삭제`}><X className="h-3 w-3" /></button></span>) : <span className="text-[11px] text-[#64748B]">야간 근무자가 지정되지 않았습니다.</span>}</div>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <label className="block text-[11px] font-semibold mb-1 text-[#1F2937]">업무명</label>
                      <ChipPicker options={titleChipOptions} value={formData.title} onChange={(val) => setFormData({ ...formData, title: val })} placeholder="예) 시설 정기 점검" alwaysShowInput allowClear={false} required editable={isAdmin} onAddOption={(label) => addChip(titleKind, titleDefaults, label)} onRemoveOption={(label) => removeChip(titleKind, titleDefaults, label)} />
                    </div>

                    <div className={`grid ${formData.task_type === 'DAILY_OTHER' ? 'grid-cols-1' : 'grid-cols-2'} gap-3`}>
                      <CalendarDatePicker
                        label="일자"
                        value={formData.start_date}
                        onChange={(date) => { if (date) setFormData({ ...formData, start_date: date }); }}
                      />
                      {formData.task_type !== 'DAILY_OTHER' && (
                        <div>
                          <label className="block text-[11px] font-semibold mb-1 text-[#1F2937]">시간대</label>
                          <AppStyledSelect
                            ariaLabel="시간대 선택"
                            value={formData.time_slot}
                            onChange={(val) => setFormData({ ...formData, time_slot: val })}
                            options={[
                              { value: '오전(08:00~12:00)', label: '오전(08:00~12:00)' },
                              { value: '오후(13:00~17:00)', label: '오후(13:00~17:00)' },
                              { value: '야간(18:00~)', label: '야간(18:00~)' },
                              { value: '종일(08:00~)', label: '종일(08:00~)' }
                            ]}
                          />
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-semibold text-[#64748B]">빠른 날짜</span>
                      {[['오늘', 0], ['내일', 1], ['모레', 2]].map(([label, offset]) => {
                        const target = shiftDateString(formatDateToYYYYMMDD(new Date()), offset as number);
                        const active = formData.start_date === target;
                        return (
                          <button key={label as string} type="button" onClick={() => setFormData({ ...formData, start_date: target, end_date: target })} className={`rounded-full border px-3 py-1 text-xs font-semibold ${active ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#E2E5E9] bg-white text-[#475569]'}`}>{label}</button>
                        );
                      })}
                    </div>

                    {formData.task_type === 'DAILY_OTHER' ? (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <label className="block text-[11px] font-semibold text-[#1F2937]">참여 인원 ({assignedList.length}/3명)</label>
                          {!isAdmin && <span className="text-[10px] font-semibold text-[#64748B]">작성자 자동 포함</span>}
                        </div>
                        <div className="flex gap-2">
                          <input type="text" placeholder="참여 인원 이름 입력 (쉼표 구분)" value={singleWorkerInput} onChange={(e) => setSingleWorkerInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddWorkerSingle('ASSIGNED'); } }} className={inputClass} />
                          <button type="button" disabled={assignedList.length >= 3} onClick={() => handleAddWorkerSingle('ASSIGNED')} className="rounded-lg bg-[#243B5A] px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1B2F49] disabled:opacity-40">추가</button>
                        </div>
                        <div className="flex flex-wrap gap-1 pt-1">
                          {assignedList.length ? assignedList.map(name => (
                            <span key={`night-${name}`} className="inline-flex items-center gap-1 rounded-full border border-violet-100 bg-violet-50 px-2 py-1 text-[11px] font-semibold text-[#243B5A]">
                              {name}
                              {(isAdmin || name.trim().toLowerCase() !== String(currentUser?.name || '').trim().toLowerCase()) && <button type="button" onClick={() => handleRemoveWorker(name, 'ASSIGNED')} aria-label={`${name} 참여 인원 삭제`}><X className="h-3 w-3" /></button>}
                            </span>
                          )) : <span className="text-[11px] text-[#64748B]">참여 인원을 추가해 주세요.</span>}
                        </div>
                        <p className="text-[10px] text-[#64748B]">최대 3명까지 등록할 수 있습니다. 관리자 등록 시 관리자는 참여 인원에 자동 포함되지 않습니다.</p>
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="flex justify-between items-center gap-2">
                          <label className="block text-[11px] font-semibold text-[#1F2937]">인원 추가</label>
                          <button type="button" onClick={() => setIsTeamManagerOpen(true)} className="rounded-md px-2 py-1 text-[10px] text-[#243B5A] hover:bg-[#EEF2F7] font-semibold transition-colors">Team 관리</button>
                        </div>
                        <div className="flex gap-2">
                          <input type="text" placeholder="이름 입력 (여러 명은 쉼표로 구분)" value={singleWorkerInput} onChange={(e) => setSingleWorkerInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddWorkerSingle('ASSIGNED'); } }} className={inputClass} />
                          <button type="button" onClick={() => handleAddWorkerSingle('ASSIGNED')} className="rounded-lg bg-[#243B5A] px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1B2F49]">추가</button>
                        </div>
                        <div className="flex gap-2 rounded-xl border border-[#E2E5E9] bg-[#FCFCFD] p-2">
                          <div className="min-w-0 flex-1">
                            <AppStyledSelect
                              ariaLabel="Team 선택"
                              value={selectedPresetTeamId}
                              onChange={(val) => setSelectedPresetTeamId(val)}
                              placeholder={presetTeams.length ? 'Team 선택 후 인원 추가' : '등록된 Team이 없습니다'}
                              options={presetTeams.map(team => ({ value: team.id, label: `${team.name} (${getCurrentTeamMembers(team).length}명)` }))}
                            />
                          </div>
                          <button type="button" onClick={handleAddPresetTeamToTask} className="shrink-0 rounded-lg border border-[#243B5A] bg-white px-3 py-2 text-xs font-semibold text-[#243B5A] transition-colors hover:bg-[#EEF2F7]">Team 추가</button>
                        </div>
                        <div className="flex flex-wrap gap-1 pt-1">
                          {assignedList.length === 0 ? (
                            <span className="text-[11px] text-[#64748B]">지정된 인원이 없습니다.</span>
                          ) : (
                            assignedList.map(name => (
                              <span key={name} className="bg-slate-100 text-[#1F2937] border border-[#E2E5E9] text-[11px] px-2 py-0.5 rounded-full flex items-center gap-1">
                                {name}{formData.task_type === 'DAILY' && restCodeByName(name, formData.start_date) && <b className={isOffCode(restCodeByName(name, formData.start_date)) ? 'text-rose-700' : 'text-amber-700'}>{restCodeByName(name, formData.start_date)}</b>}
                                <button type="button" onClick={() => handleRemoveWorker(name, 'ASSIGNED')} aria-label={`${name} 인원 삭제`}><X className="h-3 w-3" /></button>
                              </span>
                            ))
                          )}
                        </div>
                        {formData.task_type === 'DAILY' && (
                          <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50/70 p-2.5">
                            <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-900">
                              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                              {formatShortTimeSlot(formData.time_slot)} 미배정 공정인원 ({unassignedWorkersForForm.length}명)
                            </div>
                            <p className="mt-1 text-[10px] leading-relaxed text-amber-800">
                              선택한 날짜·시간대에 다른 일일업무로 배정되지 않은 공정인원입니다. 운영·관리 파트, 휴무자 및 CABIN 주간·야간 인원은 제외합니다. 종일 업무는 오전·오후 모두 배정된 것으로 계산합니다.
                            </p>
                            <div className="mt-1.5 text-[11px] leading-relaxed text-[#1F2937] break-words">
                              {unassignedWorkersForForm.length > 0 ? (
                                <div className="flex flex-wrap gap-1.5">
                                  {unassignedWorkersForForm.filter(name => !assignedList.includes(name)).map(name => (
                                    <button key={name} type="button" onClick={() => handleAddWorkerSingle('ASSIGNED', name)} className="rounded-full border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#243B5A] active:bg-amber-100">+ {name}</button>
                                  ))}
                                </div>
                              ) : '미배정 공정인원이 없습니다.'}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}

                <details open={qrScanEnabled || requireAllAssigneesConsent} className="rounded-xl border border-[#E2E5E9] bg-white">
                  <summary className="cursor-pointer list-none px-3 py-2.5 text-xs font-bold text-[#243B5A] [&::-webkit-details-marker]:hidden">추가 옵션 (QR SCAN · 전원 동의)</summary>
                  <div className="space-y-2 p-2">
                {formData.task_type === 'DAILY' && (
                  <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-3 space-y-1.5">
                    <label className="flex cursor-pointer items-start gap-2 text-xs font-semibold text-blue-900">
                      <input type="checkbox" checked={qrScanEnabled} onChange={(event) => setQrScanEnabled(event.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-blue-600" />
                      <span>QR SCAN 사용</span>
                    </label>
                    <p className="pl-6 text-[10px] leading-relaxed text-blue-800">체크한 일일업무에만 QR 스캔 상태변경 버튼이 표시됩니다. 테스트할 업무에 체크해 주세요.</p>
                  </div>
                )}

                <div className="rounded-xl border border-[#E2E5E9] bg-[#FCFCFD] p-3 space-y-1.5">
                  <label className="flex cursor-pointer items-start gap-2 text-xs font-semibold text-[#243B5A]">
                    <input
                      type="checkbox"
                      checked={requireAllAssigneesConsent}
                      onChange={(event) => setRequireAllAssigneesConsent(event.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-[#243B5A]"
                    />
                    <span>담당자 전원 동의 후 상태 변경</span>
                  </label>
                  <p className="pl-6 text-[10px] leading-relaxed text-[#64748B]">
                    체크하면 배정된 모든 인원이 각각 동의해야 대기·진행중·완료 상태로 변경됩니다. 체크하지 않으면 기존 방식과 동일합니다.
                  </p>
                </div>

                  </div>
                </details>

                <div>
                  <label className="block text-[11px] font-semibold mb-1 text-[#1F2937]">상세 설명 / 업무 내용</label>
                  <textarea rows={2} value={formData.description} onChange={(e) => setFormData({ ...formData, description: e.target.value })} className="w-full rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-3 py-2 text-xs text-[#1F2937] outline-none transition-colors focus:border-[#243B5A] focus:bg-white resize-none" />
                </div>

                {formData.task_type === 'DAILY' && (
                  <div className="space-y-2 rounded-xl border border-[#E2E5E9] bg-[#FCFCFD] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-[11px] font-bold text-[#243B5A]">업무 사진 첨부 (최대 3장)</label>
                      <span className="text-[10px] text-[#64748B]">{keptExistingPhotoPaths.length + selectedPhotoFiles.length}/3장</span>
                    </div>
                    <p className="text-[10px] text-[#64748B]">사진은 자동으로 크기와 용량을 줄여 저장합니다. 업무 등록 후에도 추가할 수 있습니다.</p>
                    {keptExistingPhotoPaths.length > 0 && (
                      <p className="text-[10px] font-medium text-emerald-700">기존 등록 사진 {keptExistingPhotoPaths.length}장 유지 중 (각 사진의 ×로 삭제 가능)</p>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      {keptExistingPhotoPaths.map((path, index) => {
                        const { data } = supabase.storage.from('daily-work-photos').getPublicUrl(path);
                        return (
                          <div key={path} className="relative">
                            <img src={data.publicUrl} alt={`기존 등록 사진 ${index + 1}`} className="h-16 w-16 rounded-lg border border-[#E2E5E9] object-cover" />
                            <button type="button" onClick={() => setKeptExistingPhotoPaths(prev => prev.filter(item => item !== path))} className="absolute -right-1.5 -top-1.5 rounded-full bg-red-600 p-1 text-white" aria-label="기존 사진 삭제"><X className="h-3 w-3" /></button>
                            <span className="mt-0.5 block max-w-16 truncate text-[9px] text-[#64748B]">기존 사진 {index + 1}</span>
                          </div>
                        );
                      })}
                      <label className={`cursor-pointer rounded-lg border border-[#D7DEE8] bg-white px-3 py-2 text-xs font-semibold text-[#243B5A] ${keptExistingPhotoPaths.length + selectedPhotoFiles.length >= 3 ? 'pointer-events-none opacity-40' : 'hover:bg-[#F5F6F8]'}`}>
                        사진 선택
                        <input
                          type="file"
                          accept="image/*"
                          multiple
                          disabled={keptExistingPhotoPaths.length + selectedPhotoFiles.length >= 3}
                          className="hidden"
                          onChange={async (event) => {
                            const input = event.currentTarget;
                            const picked = Array.from(input.files || []);
                            input.value = '';
                            const available = 3 - keptExistingPhotoPaths.length - selectedPhotoFiles.length;
                            if (picked.length > available) {
                              showCustomAlert('사진 개수 제한', `업무 사진은 총 3장까지 등록할 수 있습니다. ${available}장만 추가할 수 있습니다.`);
                            }
                            const filesToAdd = picked.slice(0, Math.max(0, available));
                            if (!filesToAdd.length) return;
                            try {
                              const compressed = await Promise.all(filesToAdd.map(compressDailyWorkPhoto));
                              setSelectedPhotoFiles(prev => [...prev, ...compressed]);
                              setSelectedPhotoPreviews(prev => [...prev, ...compressed.map(file => URL.createObjectURL(file))]);
                            } catch (photoError: any) {
                              showCustomAlert('사진 처리 오류', photoError?.message || '사진을 처리하지 못했습니다.');
                            }
                          }}
                        />
                      </label>
                      {selectedPhotoFiles.map((file, index) => (
                        <div key={`${file.name}-${index}`} className="relative">
                          <img src={selectedPhotoPreviews[index]} alt={`첨부 사진 ${index + 1}`} className="h-16 w-16 rounded-lg border border-[#E2E5E9] object-cover" />
                          <button type="button" onClick={() => {
                            URL.revokeObjectURL(selectedPhotoPreviews[index]);
                            setSelectedPhotoFiles(prev => prev.filter((_, i) => i !== index));
                            setSelectedPhotoPreviews(prev => prev.filter((_, i) => i !== index));
                          }} className="absolute -right-1.5 -top-1.5 rounded-full bg-slate-800 p-1 text-white" aria-label="선택 사진 제거"><X className="h-3 w-3" /></button>
                          <span className="mt-0.5 block max-w-16 truncate text-[9px] text-[#64748B]">{Math.round(file.size / 1024)}KB</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="sticky -bottom-4 sm:-bottom-5 -mx-4 -mb-4 flex gap-2 border-t border-[#E2E5E9] bg-white px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 sm:-mx-5 sm:-mb-5 sm:px-5">
                  <button type="button" onClick={() => setIsModalOpen(false)} className="h-11 flex-1 rounded-lg border border-[#E2E5E9] text-sm font-semibold hover:bg-[#F5F6F8]">취소</button>
                  <button type="submit" className="h-11 flex-[2] rounded-lg bg-[#243B5A] text-sm font-bold text-white hover:bg-[#1B2F49] transition-colors">저장</button>
                </div>
              </form>
            </div>
          </div>
        )}

      </div>

      {photoViewerTask && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/70 p-4" onClick={() => setPhotoViewerTask(null)}>
          <div role="dialog" aria-modal="true" aria-label="업무 사진" onClick={event => event.stopPropagation()} className="max-h-[90dvh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-[#E2E5E9] bg-white p-4 shadow-[0_16px_40px_rgba(15,23,42,0.3)]">
            <div className="mb-3 flex items-center justify-between gap-2 border-b border-[#E2E5E9] pb-3">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-bold text-[#243B5A]">업무 사진</h3>
                <p className="truncate text-[11px] text-[#64748B]">{photoViewerTask.title}</p>
              </div>
              <button type="button" onClick={() => setPhotoViewerTask(null)} className="rounded-lg p-1.5 text-[#64748B] hover:bg-[#F5F6F8]" aria-label="사진 닫기"><X className="h-4 w-4" /></button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(photoViewerTask.photo_paths || []).map((path, index) => {
                const { data } = supabase.storage.from('daily-work-photos').getPublicUrl(path);
                return <a key={path} href={data.publicUrl} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-xl border border-[#E2E5E9] bg-[#F5F6F8]">
                  <img src={data.publicUrl} alt={`업무 사진 ${index + 1}`} loading="lazy" className="max-h-[55dvh] w-full object-contain" />
                </a>;
              })}
            </div>
          </div>
        </div>
      )}

     <QrScanModal
  isOpen={isQrModalOpen}
  onClose={() => setIsQrModalOpen(false)}
  onScanSuccess={async (data) => {
    if (!qrTargetTask) return;
    const gps = { lat: data.latitude, lon: data.longitude };
    setPendingGpsData(gps);
    const isStartScan = qrTargetTask.status === 'PENDING';
    const nextStatus = isStartScan ? 'IN_PROGRESS' : 'COMPLETED';
    // 스캔 시점에 직원별 기록을 먼저 저장해 전원 동의/상태저장 분기와 무관하게 누락되지 않도록 합니다.
    const scanPhase = isStartScan ? 'START' : 'FINISH';
    const scanUserName = String(currentUser?.name || '').trim() || '이름 미확인';
    try {
      // 동일 업무/단계/직원 QR 기록이 이미 존재하면 재등록을 차단합니다.
      const { data: existingScan, error: existingScanError } = await supabase.from('task_qr_scan_records')
        .select('id')
        .eq('task_id', qrTargetTask.id)
        .eq('scan_phase', scanPhase)
        .eq('user_name', scanUserName)
        .maybeSingle();
      if (existingScanError) throw existingScanError;
      if (existingScan) {
        setPendingGpsData(null);
        setIsQrModalOpen(false);
        showCustomAlert('QR 스캔 확인', '이미 등록하였습니다.');
        return;
      }

      const { error: recordError } = await supabase.from('task_qr_scan_records').upsert({
        task_id: qrTargetTask.id,
        scan_phase: scanPhase,
        user_name: scanUserName,
        latitude: data.latitude,
        longitude: data.longitude,
        scanned_at: new Date().toISOString(),
      }, { onConflict: 'task_id,scan_phase,user_name' });
      if (recordError) throw recordError;

      // 전원 동의 대상 업무에서는 종료 QR 스캔 자체를 해당 직원의 완료 동의로 등록합니다.
      if (!isStartScan && qrTargetTask.require_all_assignees_consent === true) {
        const participant = getTaskParticipants(qrTargetTask).find(person =>
          person.name.trim().toLowerCase() === String(currentUser?.name || '').trim().toLowerCase()
        );
        if (!participant) throw new Error('이 업무의 담당자로 확인되지 않아 동의를 등록할 수 없습니다.');
        const { error: consentError } = await supabase.from('task_status_consents').upsert({
          task_id: qrTargetTask.id,
          target_status: 'COMPLETED',
          user_id: participant.userId,
          user_name: participant.name,
        }, { onConflict: 'task_id,target_status,user_id' });
        if (consentError) throw consentError;
      }
    } catch (recordError: any) {
      showCustomAlert('QR 기록/동의 저장 실패', `스캔은 인식했지만 기록 또는 동의 저장에 실패했습니다.\n${recordError?.message || '알 수 없는 오류'}`);
      setPendingGpsData(null);
      return; // 저장 실패를 동의/스캔 성공으로 취급하지 않고 상태변경창도 진행하지 않습니다.
    }
    setStatusChangeModal({
      open: false,
      task: qrTargetTask,
      targetStatus: nextStatus,
      remarks: qrTargetTask.remarks || '',
    });
    statusChangeRemarksRef.current = qrTargetTask.remarks || '';
    // 시작 스캔은 기존 안전확인 유지. 종료 스캔은 스캔 자체를 동의로 간주하고
    // 비고 작성용 기존 상태변경창을 바로 엽니다.
    setStatusSafetyChecks([]);
    // QR 종료 흐름은 안전서약 확인을 먼저 한 번 수행한 뒤 비고 상태변경창으로 이동합니다.
    // 안전 확인 완료 콜백에서 상태변경창을 열므로 여기서 직접 열지 않아 반복 호출되지 않습니다.
    setStatusSafetyModal(isStartScan ? 'START' : 'FINISH');
    if (!isStartScan) {
      setStatusChangeModal({ open: false, task: qrTargetTask, targetStatus: 'COMPLETED', remarks: qrTargetTask.remarks || '' });
      statusChangeRemarksRef.current = qrTargetTask.remarks || '';
    }
  }}
/>

      {locationViewModal.open && locationViewModal.task && (() => {
  const target = locationViewModal.task;
  const hasCoords = target.latitude != null && target.longitude != null;
  const kstTimeText = target.qr_scanned_at
    ? new Intl.DateTimeFormat('ko-KR', {
        timeZone: 'Asia/Seoul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(new Date(target.qr_scanned_at))
    : '기록 없음';

  return (
    <div
      className="fixed inset-0 z-[150] flex items-center justify-center bg-slate-900/40 p-4"
      onClick={() => setLocationViewModal({ open: false, task: null })}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-2xl border border-[#E2E5E9] bg-white p-5 shadow-xl space-y-4"
      >
        <div className="flex items-center justify-between border-b border-[#E2E5E9] pb-3">
          <h3 className="text-sm font-bold text-[#243B5A]">직원별 현장 QR 기록</h3>
          <button
            type="button"
            onClick={() => setLocationViewModal({ open: false, task: null })}
            className="rounded-lg p-1 text-[#64748B] hover:bg-[#F5F6F8]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-2">
          <h4 className="text-xs font-bold text-[#243B5A]">직원별 QR 스캔 기록</h4>
          {qrScanRecordsError && <div className="rounded-lg bg-rose-50 p-2 text-xs text-rose-700">기록 조회 실패: {qrScanRecordsError} — Supabase SQL 및 테이블 권한을 확인하세요.</div>}
          {!qrScanRecordsError && qrScanRecords.length === 0 && <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-500">직원별 기록이 없습니다. 스캔 기록 저장 또는 SQL 실행 여부를 확인하세요.</div>}
          {qrScanRecords.length > 0 && (
          <div className="space-y-2">
            <div className="max-h-56 overflow-y-auto rounded-xl border border-[#E2E5E9]">
              {qrScanRecords.map((record, index) => {
                const recordTime = record.scanned_at ? new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(record.scanned_at)) : '시간 없음';
                const recordHasCoords = record.latitude != null && record.longitude != null;
                return <div key={`${record.user_name}-${record.scan_phase}-${index}`} className="border-b last:border-b-0 border-[#E2E5E9] p-2.5 text-xs space-y-1">
                  <div className="flex justify-between gap-2"><span className="font-bold text-[#1F2937]">{record.user_name}</span><span className={`font-bold ${record.scan_phase === 'START' ? 'text-emerald-700' : 'text-blue-700'}`}>{record.scan_phase === 'START' ? '시작 스캔' : '종료 스캔'}</span></div>
                  <div className="text-[#64748B]">{recordTime} (KST)</div>
                  <div className="flex justify-between items-center gap-2"><span className="font-mono text-[11px]">{recordHasCoords ? `${Number(record.latitude).toFixed(6)}, ${Number(record.longitude).toFixed(6)}` : '좌표 없음'}</span>{recordHasCoords && <a className="font-bold text-blue-600 underline whitespace-nowrap" href={`https://www.google.com/maps?q=${record.latitude},${record.longitude}`} target="_blank" rel="noopener noreferrer">위치보기</a>}</div>
                </div>;
              })}
            </div>
          </div>
          )}
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setLocationViewModal({ open: false, task: null })}
            className="flex-1 rounded-xl border border-[#D7DEE8] py-2 text-xs font-bold text-[#243B5A] hover:bg-[#F5F6F8]"
          >
            닫기
          </button>
          {hasCoords ? (
            <a
              href={`https://www.google.com/maps?q=${target.latitude},${target.longitude}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1 rounded-xl bg-blue-600 py-2 text-center text-xs font-bold text-white hover:bg-blue-700"
            >
              구글 맵 열기
            </a>
          ) : (
            <button
              type="button"
              disabled
              className="flex-1 rounded-xl bg-slate-200 py-2 text-xs font-bold text-slate-500 cursor-not-allowed"
            >
              좌표 없음
            </button>
          )}
        </div>
      </div>
    </div>
  );
})()}
    </div>
  );
}
