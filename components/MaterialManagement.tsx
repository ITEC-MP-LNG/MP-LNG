'use client';

import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { 
  Plus, 
  Pencil, 
  Trash2, 
  X, 
  Package, 
  ArrowUpRight, 
  ArrowDownRight,
  Bell,
  ChevronDown,
  BarChart3,
  ChevronUp,
  Settings,
  History,
  AlertTriangle
} from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import UsageMemoPicker, { rememberUsageMemo } from './UsageMemoPicker';
import { supabase } from '@/lib/supabase';
import { DialogCard, TopNotice, TopLayer } from '@/components/TopLayer';
import ExcelJS from 'exceljs';
import ConsumableUsageReport from './ConsumableUsageReport';
import CalendarDatePicker from './CalendarDatePicker';
import ChipPick from '@/components/ChipPick';
import CalibrationReturn from '@/components/CalibrationReturn';
import { isReplacedItem } from '@/lib/calibration';
import { addUsageSheets, type UsageReport } from '@/lib/consumableUsage';

// 이력 한 줄의 상태 판단 (기존 버튼 노출 조건과 동일)
function getLogFlags(log: { type?: string; item_name?: string; batch_id?: string | null }) {
  const type = String(log.type || '');
  const name = String(log.item_name || '');
  const completed = type.includes('반납완료') || type.includes('교정 반입');
  const consumableUsage = type.includes('소모성 사용');
  const isBatch = Boolean(log.batch_id) && !completed && name.includes('일괄 불출');
  const canReturn = isBatch || (!consumableUsage && !completed && !type.includes('입고') && !type.includes('폐기') && !name.includes('[CABIN'));
  return { type, completed, consumableUsage, isBatch, canReturn };
}

// 재고 상태: 최소 보유수량 기준. 기준의 CAUTION_RATIO 배 이하이면 '주의', 기준 이하이면 '부족'
const CAUTION_RATIO = 1.5;
type StockStatus = '정상' | '주의' | '부족';
function getStockStatus(item: { quantity?: number; min_quantity?: number }): { status: StockStatus; hasMin: boolean } {
  const min = Number(item.min_quantity || 0);
  const qty = Number(item.quantity || 0);
  if (!(min > 0)) return { status: '정상', hasMin: false };
  if (qty <= min) return { status: '부족', hasMin: true };
  if (qty <= min * CAUTION_RATIO) return { status: '주의', hasMin: true };
  return { status: '정상', hasMin: true };
}

// 소모성 수량 흐름: 총 입고(최초 보유 + 이후 입고) - 폐기 - 현재 보유 = 사용량
// 사용 이력(최근 20건만 조회됨)에 의존하지 않고 재고 행에 저장된 값만으로 계산합니다.
function getConsumableFlow(item: { quantity?: number; initial_quantity?: number; received_total?: number; disposed_total?: number }) {
  const initial = Number(item.initial_quantity);
  const remaining = Number(item.quantity || 0);
  const disposed = Number(item.disposed_total || 0);
  if (!Number.isFinite(initial) || item.initial_quantity === null || item.initial_quantity === undefined) {
    return { reliable: false, totalIn: 0, used: 0, disposed, remaining };
  }
  const totalIn = initial + Number(item.received_total || 0);
  return { reliable: true, totalIn, used: Math.max(0, totalIn - disposed - remaining), disposed, remaining };
}

const DISPOSE_REASONS = ['파손', '노후', '분실', '불량', '유통기한 경과', '기타'];

function formatLogTime(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function logDayLabel(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const key = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  const now = new Date();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (key(d) === key(now)) return '오늘';
  if (key(d) === key(yesterday)) return '어제';
  return `${d.getMonth() + 1}월 ${d.getDate()}일`;
}

// 자체 정의된 타입
export interface AppUser {
  id: string | number;
  name: string;
  role?: string;
}

export interface InventoryItem {
  id: string | number;
  type: string;
  code?: string;
  no?: string;
  name?: string;
  item?: string;
  category?: string;
  sheet_name?: string;
  vbt_type?: string;
  sub_equipment?: string;
  quantity: number;
  unit: string;
  min_quantity?: number;
  initial_quantity?: number;
  received_total?: number;
  disposed_total?: number;
  location?: string;
  location_or_section?: string;
  maker_model?: string;
  serial_number?: string;
  cert_no?: string;
  calibration_date?: string;
}

export interface InventoryLog {
  id: string | number;
  inventory_id?: string | number;
  item_code?: string;
  item_name?: string;
  type: string;
  quantity: number;
  worker_name?: string;
  issued_by?: string;
  returned_by?: string;
  memo?: string;
  batch_id?: string | null;
  is_new?: boolean;
  created_at: string;
}

interface InventoryReturnHistory {
  id: string | number;
  inventory_id?: string | number | null;
  item_code?: string | null;
  item_name?: string | null;
  quantity: number;
  issued_by: string;
  returned_by: string;
  issued_at?: string | null;
  returned_at: string;
  memo?: string | null;
  created_at: string;
}

interface MaterialManagementProps {
  currentUser: AppUser;
  isAdmin: boolean;
  inventoryList: InventoryItem[];
  inventoryLogs: InventoryLog[];
  loadingInventory: boolean;
  showMinStockAlert: boolean;
  setShowMinStockAlert: (show: boolean) => void;
  lowStockItems: InventoryItem[];
  fetchInventory: () => Promise<void>;
  fetchInventoryLogs: () => Promise<void>;
}

type MainTab = '고정' | '소모성' | 'CABIN';
type VbtSubCategory = '1L' | '1S' | '2L' | '2S' | 'FLAT' | '기타';

/** cert.tsx 스타일을 참조한 앱 공통 달력 날짜 선택 컴포넌트 */
export default function MaterialManagement({
  currentUser,
  isAdmin,
  inventoryList: allInventory = [],
  inventoryLogs = [],
  loadingInventory,
  showMinStockAlert,
  setShowMinStockAlert,
  lowStockItems,
  fetchInventory,
  fetchInventoryLogs,
}: MaterialManagementProps) {
  const [inventoryTab, setInventoryTab] = useState<MainTab>('고정');
  const [searchQuery, setSearchQuery] = useState('');
  const [showCategoryHome, setShowCategoryHome] = useState(true);
  const [showExcelDownloadMenu, setShowExcelDownloadMenu] = useState(false);
  const [showUsageReport, setShowUsageReport] = useState(false);
  const [cabinInventoryList, setCabinInventoryList] = useState<any[]>([]);
  const [loadingCabin, setLoadingCabin] = useState<boolean>(false);

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm?: () => void | Promise<void>;
  }>({ isOpen: false, title: '', message: '' });

  const showConfirm = (title: string, message: string, onConfirm: () => void | Promise<void>) => {
    setConfirmModal({ isOpen: true, title, message, onConfirm });
  };

  const showCenterToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage(null);
    }, 2500);
  };
 
  // 목록·집계에서는 교정 때 교체되어 나간 자재를 빼고, 이력 조회에는 전체(allInventory)를 씁니다.
  const inventoryList = useMemo(() => allInventory.filter(item => !isReplacedItem(item)), [allInventory]);
  const [calibrationReturnItem, setCalibrationReturnItem] = useState<any | null>(null);

  const findInventoryItemForLog = useCallback((log: InventoryLog) => {
    if (log.inventory_id !== undefined && log.inventory_id !== null && log.inventory_id !== '') {
      const byId = allInventory.find(i => String(i.id) === String(log.inventory_id));
      if (byId) return byId;
    }
    if (log.item_name) {
      return allInventory.find(i => i.name === log.item_name);
    }
    return undefined;
  }, [allInventory]);

  // 반납 모달 상태
  const [showReturnModal, setShowReturnModal] = useState<boolean>(false);
  const [targetReturnLog, setTargetReturnLog] = useState<InventoryLog | null>(null);
  const [returnQty, setReturnQty] = useState<number>(1);
  const [returnHasIssue, setReturnHasIssue] = useState<boolean>(false);
  const [returnMemo, setReturnMemo] = useState<string>('');
  const [returnBatchItems, setReturnBatchItems] = useState<any[]>([]);
  const [returnIssueItemIds, setReturnIssueItemIds] = useState<string[]>([]);
  const returnSubmittingRef = useRef(false);

  // 이력 수정 모달 상태
  const [showEditLogModal, setShowEditLogModal] = useState<boolean>(false);
  const [targetEditLog, setTargetEditLog] = useState<InventoryLog | null>(null);
  const [editLogQty, setEditLogQty] = useState<number>(1);
  const [editLogMemo, setEditLogMemo] = useState<string>('');

  const [pendingDeleteLogId, setPendingDeleteLogId] = useState<string | number | null>(null);
  const [showBatchDeleteConfirm, setShowBatchDeleteConfirm] = useState<boolean>(false);

  // CABIN 전용 추가 상태
  const [selectedCabinIds, setSelectedCabinIds] = useState<string[]>([]);

  // 기자재 일괄 불출 상태
  const [selectedFixedIds, setSelectedFixedIds] = useState<string[]>([]);

  // 소모성 자재 일괄 사용 상태
  const [selectedConsumableIds, setSelectedConsumableIds] = useState<string[]>([]);
  const [cabinCalibrationOnly, setCabinCalibrationOnly] = useState<boolean>(false);
  const [showCabinBatchModal, setShowCabinBatchModal] = useState<boolean>(false);
  const [cabinBatchMemo, setCabinBatchMemo] = useState<string>('');
  
  // CABIN 일괄 반납 모달 상태
  const [showCabinBatchReturnModal, setShowCabinBatchReturnModal] = useState<boolean>(false);
  const [cabinBatchReturnMemo, setCabinBatchReturnMemo] = useState<string>('');
  const [cabinBatchReturnHasIssue, setCabinBatchReturnHasIssue] = useState<boolean>(false);
  const [cabinBatchIssueIds, setCabinBatchIssueIds] = useState<string[]>([]);
  const [batchReturnProcessingId, setBatchReturnProcessingId] = useState<string | null>(null);

  const [fixedSubCategories, setFixedSubCategories] = useState<string[]>([
    '압력계', '가스측정기', 'VBT', '공구', '무선 배터리', '교정', '기타'
  ]);
  const [selectedFixedSubCategory, setSelectedFixedSubCategory] = useState<string>('압력계');

  const [consumableSubCategories, setConsumableSubCategories] = useState<string[]>([
    '검사약품', '기밀', '기타'
  ]);
  const [selectedConsumableCategory, setSelectedConsumableCategory] = useState<string>('검사약품');

  useEffect(() => {
    let cancelled = false;
    const loadSubCategories = async () => {
      try {
        const { data, error } = await supabase
          .from('inventory_subcategories')
          .select('inventory_type, name, sort_order')
          .in('inventory_type', ['고정', '소모성'])
          .order('sort_order', { ascending: true, nullsFirst: false });
        if (error) throw error;
        if (cancelled || !data || data.length === 0) return;
        const fixed = data.filter((row: any) => row.inventory_type === '고정').map((row: any) => row.name);
        const consumable = data.filter((row: any) => row.inventory_type === '소모성').map((row: any) => row.name);
        if (fixed.length) {
          setFixedSubCategories(fixed);
          setSelectedFixedSubCategory(current => fixed.includes(current) ? current : fixed[0]);
        }
        if (consumable.length) {
          setConsumableSubCategories(consumable);
          setSelectedConsumableCategory(current => consumable.includes(current) ? current : consumable[0]);
        }
      } catch (error) {
        console.error('서브 카테고리 불러오기 실패:', error);
      }
    };
    loadSubCategories();
    return () => { cancelled = true; };
  }, []);

  const persistSubCategories = async (type: '고정' | '소모성' | 'CABIN', categories: string[]) => {
    const cleaned = Array.from(new Set(categories.map(value => value.trim()).filter(Boolean)));

    const { data: existingRows, error: existingError } = await supabase
      .from('inventory_subcategories')
      .select('id, name')
      .eq('inventory_type', type);
    if (existingError) throw existingError;

    for (let index = 0; index < cleaned.length; index++) {
      const name = cleaned[index];
      const existing = (existingRows || []).find((row: any) => row.name === name);
      if (existing) {
        const { error } = await supabase
          .from('inventory_subcategories')
          .update({ sort_order: index })
          .eq('id', existing.id);
        if (error) throw error;
      } else {
        const { error } = await supabase
          .from('inventory_subcategories')
          .insert([{ inventory_type: type, name, sort_order: index }]);
        if (error) throw error;
      }
    }

    const namesToKeep = new Set(cleaned);
    const obsoleteIds = (existingRows || [])
      .filter((row: any) => !namesToKeep.has(String(row.name || '').trim()))
      .map((row: any) => row.id);
    if (obsoleteIds.length > 0) {
      const { error } = await supabase
        .from('inventory_subcategories')
        .delete()
        .in('id', obsoleteIds);
      if (error) throw error;
    }
  };

  const [customCabinSheets, setCustomCabinSheets] = useState<string[]>([]);
  const [selectedCabinSheet, setSelectedCabinSheet] = useState<string>('');

  const [selectedCabinTextSubTag, setSelectedCabinTextSubTag] = useState<string>('');

  const [isCabinSheetModalOpen, setIsCabinSheetModalOpen] = useState<boolean>(false);
  const [newSheetInput, setNewSheetInput] = useState<string>('');
  const [editingSheetIndex, setEditingSheetIndex] = useState<number | null>(null);
  const [editSheetInputValue, setEditSheetInputValue] = useState<string>('');


  const [selectedVbtSubCategory, setSelectedVbtSubCategory] = useState<VbtSubCategory>('1L');

  const [isSubCatModalOpen, setIsSubCatModalOpen] = useState<boolean>(false);
  const [kindOpenedFromCategory, setKindOpenedFromCategory] = useState(false);
  const [newSubCatInput, setNewSubCatInput] = useState<string>('');
  const [editingSubCatIndex, setEditingSubCatIndex] = useState<number | null>(null);
  const [editSubCatInputValue, setEditSubCatInputValue] = useState<string>('');

  const [isAlertBannerOpen, setIsAlertBannerOpen] = useState(false);
  const [isHistorySectionOpen, setIsHistorySectionOpen] = useState(true);
  const [historyView, setHistoryView] = useState<'OPEN' | 'ALL'>('ALL'); // 'OPEN'(미반납 현황)은 보류
  const [expandedLogId, setExpandedLogId] = useState<string | number | null>(null);
  const [logSelectMode, setLogSelectMode] = useState(false);
  


  const [showInventorySheet, setShowInventorySheet] = useState(false);
  const [showMoreFields, setShowMoreFields] = useState(false);
  // '저장 후 계속 추가' 중에는 목록 새로고침을 미루고, 시트를 닫을 때 한 번만 불러옵니다 (호출 최소화).
  const inventoryDirtyRef = useRef(false);
  const cabinDirtyRef = useRef(false);
  const [editingItem, setEditingItem] = useState<any | null>(null);
  
  const [showLogSheet, setShowLogSheet] = useState(false);
  const [targetItem, setTargetItem] = useState<any | null>(null);
  const [logType, setLogType] = useState<string>('불출');
  const [logSubmitting, setLogSubmitting] = useState(false);
  const [logQty, setLogQty] = useState<number>(1);
  const [logHasIssue, setLogHasIssue] = useState<boolean>(false);
  const [logMemo, setLogMemo] = useState('');

  const [selectedLogIds, setSelectedLogIds] = useState<string[]>([]);
  const [historyTypeFilter, setHistoryTypeFilter] = useState<'전체' | '기자재' | '소모성' | '교정' | '교정반입완료' | 'CABIN'>('전체');
  const [historyCategoryFilter, setHistoryCategoryFilter] = useState<string>('전체');
  const [returnHistoryCategoryFilter, setReturnHistoryCategoryFilter] = useState<string>('전체');
  const [isReturnHistoryOpen, setIsReturnHistoryOpen] = useState(false);
  const [returnHistories, setReturnHistories] = useState<InventoryReturnHistory[]>([]);
  const [loadingReturnHistories, setLoadingReturnHistories] = useState(false);
  const [pendingDeleteReturnHistoryId, setPendingDeleteReturnHistoryId] = useState<string | number | null>(null);
  
  // 반납 이력 다중 선택 및 일괄 삭제 상태 추가
  const [selectedReturnHistoryIds, setSelectedReturnHistoryIds] = useState<string[]>([]);
  const [showBatchDeleteReturnHistoryConfirm, setShowBatchDeleteReturnHistoryConfirm] = useState<boolean>(false);

  const [calibrationAlertItems, setCalibrationAlertItems] = useState<{ item: any; daysLeft: number; calDate: string; nextCalDate: string }[]>([]);

  const cleanSheetName = (rawName: string) => {
    if (!rawName) return '';
    return rawName.replace(/^\d+[\.\-\s]+/, '').trim();
  };

  const fetchCabinInventory = useCallback(async () => {
    setLoadingCabin(true);
    try {
      const { data, error } = await supabase
        .from('cabin_inventory')
        .select('id, no, item, sheet_name, location_or_section, maker_model, serial_number, cert_no, calibration_date');
      if (error) throw error;
      
      const formattedData = (data || []).map((row: any) => ({
        ...row,
        type: 'CABIN',
        code: row.no || `CBN-${row.id}`,
        name: row.item || '제목 없음',
        category: row.sheet_name || '기타',
        quantity: 1,
        unit: 'EA',
        location: row.location_or_section || 'CABIN',
        sub_equipment: row.calibration_date ? `${row.calibration_date}` : null
      }));

      setCabinInventoryList(formattedData);

      const sheets = new Set<string>();
      formattedData.forEach((item: any) => {
        if (item.sheet_name) {
          sheets.add(cleanSheetName(item.sheet_name));
        }
      });

      const sortedSheets = Array.from(sheets).sort((a, b) => {
        const isCA = a.toUpperCase().startsWith('C#');
        const isCB = b.toUpperCase().startsWith('C#');

        if (isCA && isCB) {
          const numA = parseInt(a.replace(/[^0-9]/g, '')) || 0;
          const numB = parseInt(b.replace(/[^0-9]/g, '')) || 0;
          return numA - numB;
        }
        if (isCA) return -1;
        if (isCB) return 1;

        return a.localeCompare(b);
      });

      let orderedSheets = sortedSheets;
      try {
        const { data: savedSheets, error: savedSheetError } = await supabase
          .from('inventory_subcategories')
          .select('name, sort_order')
          .eq('inventory_type', 'CABIN')
          .order('sort_order', { ascending: true, nullsFirst: false });
        if (!savedSheetError && savedSheets && savedSheets.length > 0) {
          const savedNames = savedSheets
            .map((row: any) => cleanSheetName(String(row.name || '')))
            .filter(Boolean);
          const uniqueSavedNames = Array.from(new Set(savedNames));
          const newSheets = sortedSheets.filter(name => !uniqueSavedNames.includes(name));
          orderedSheets = [...uniqueSavedNames, ...newSheets];
        }
      } catch (savedOrderError) {
        console.error('CABIN 서브탭 순서 불러오기 실패:', savedOrderError);
      }

      setCustomCabinSheets(orderedSheets);
      if (orderedSheets.length > 0) {
        setSelectedCabinSheet(current =>
          !current || !orderedSheets.includes(current) ? orderedSheets[0] : current
        );
      }
    } catch (err: any) {
      console.error('cabin_inventory 로드 실패:', err.message);
    } finally {
      setLoadingCabin(false);
    }
  }, []);

  useEffect(() => {
    if (inventoryTab === 'CABIN') {
      fetchCabinInventory();
    }
  }, [inventoryTab, fetchCabinInventory]);

  const cabinTextSubTagsForSheet = useMemo(() => {
    const filteredBySheet = cabinInventoryList.filter(item => cleanSheetName(item.sheet_name) === selectedCabinSheet);
    const tags = new Set<string>();
    filteredBySheet.forEach(item => {
      const itemNameLower = (item.item || '').toLowerCase();
      if (itemNameLower.includes('transmitter')) tags.add('Transmitter');
      else if (itemNameLower.includes('gauge')) tags.add('Gauge');
      else if (itemNameLower.includes('sensor')) tags.add('Sensor');
      else if (itemNameLower.includes('switch')) tags.add('Switch');
      else if (itemNameLower.includes('valve')) tags.add('Valve');
      else {
        const firstWord = (item.item || '').split(' ')[0];
        if (firstWord) tags.add(firstWord);
      }
    });
    return Array.from(tags).sort();
  }, [cabinInventoryList, selectedCabinSheet]);

  const handleSelectCabinSheet = (sheetName: string) => {
    setSelectedCabinSheet(sheetName);
    setSelectedCabinIds([]);
    setSelectedItemSubCategory('전체 보기');
  };

  useEffect(() => {
    if (cabinTextSubTagsForSheet.length > 0) {
      if (!selectedCabinTextSubTag || !cabinTextSubTagsForSheet.includes(selectedCabinTextSubTag)) {
        setSelectedCabinTextSubTag(cabinTextSubTagsForSheet[0]);
      }
    } else {
      setSelectedCabinTextSubTag('');
    }
  }, [cabinTextSubTagsForSheet, selectedCabinTextSubTag]);

  useEffect(() => {
    const targetList = inventoryTab === 'CABIN' ? cabinInventoryList : inventoryList;
    if (!targetList || targetList.length === 0) return;

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const upcomingCalibrations: { item: any; daysLeft: number; calDate: string; nextCalDate: string }[] = [];

    targetList.forEach((item) => {
      let calDateStr = '';
      if (inventoryTab === 'CABIN') {
        calDateStr = item.calibration_date || '';
      } else {
        const subEquip = item.sub_equipment || '';
        const parts = subEquip.split('|').map((s: string) => s.trim());
        calDateStr = parts.length >= 2 ? parts[1] : parts[0];
      }

      // 교정 반출 상태인 장비는 교정 예정 목록에서 제외합니다.
      // 교정 반입 로그가 이후에 기록되면 다시 예정 목록에 표시됩니다.
      const itemCalibrationLogs = inventoryLogs
        .filter((log: any) => String(log.inventory_id ?? '') === String(item.id) && String(log.type || '').includes('교정'))
        .sort((a: any, b: any) => new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime());
      const latestCalibrationLog = itemCalibrationLogs[itemCalibrationLogs.length - 1];
      const isCurrentlyOutForCalibration = Boolean(latestCalibrationLog && String(latestCalibrationLog.type || '').includes('교정 반출'));

      if (calDateStr && !isCurrentlyOutForCalibration) {
        // '차기교정일: 2027.03.24'처럼 글자가 섞인 날짜는 아이폰에서 읽지 못하므로 숫자만 뽑아 씁니다.
        const [, y, m, d] = /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/.exec(calDateStr) || [];
        const nextCalDate = new Date(Number(y), Number(m) - 1, Number(d));
        if (!isNaN(nextCalDate.getTime())) {
          nextCalDate.setHours(0, 0, 0, 0);
          const diffDays = Math.ceil((nextCalDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

          if (diffDays <= 30) {
            upcomingCalibrations.push({
              item,
              daysLeft: diffDays,
              calDate: inventoryTab === 'CABIN' ? (item.calibration_date || '') : '',
              nextCalDate: `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`
            });
          }
        }
      }
    });

    setCalibrationAlertItems(upcomingCalibrations);
  }, [inventoryList, cabinInventoryList, inventoryTab, inventoryLogs]);

  const parseCalDates = (subEquipment: string | null | undefined) => {
    if (!subEquipment) return { calDate: '', nextCalDate: '' };
    const parts = subEquipment.split('|').map(s => s.trim());
    if (parts.length >= 2) {
      return { calDate: parts[0], nextCalDate: parts[1] };
    }
    return { calDate: subEquipment, nextCalDate: '' };
  };

  const [itemSubCategoryRows, setItemSubCategoryRows] = useState<any[]>([]);
  const [selectedItemSubCategory, setSelectedItemSubCategory] = useState<string>('전체 보기');
  const [isItemSubCatModalOpen, setIsItemSubCatModalOpen] = useState<boolean>(false);
  const [inventoryListPage, setInventoryListPage] = useState<number>(1);
  const [newItemSubCatName, setNewItemSubCatName] = useState<string>('');
  const [newItemSubCatMaterialNames, setNewItemSubCatMaterialNames] = useState<string[]>([]);
  const [editingItemSubCatId, setEditingItemSubCatId] = useState<string | number | null>(null);
  const [editingItemSubCatName, setEditingItemSubCatName] = useState<string>('');
  const [editingItemSubCatMaterialNames, setEditingItemSubCatMaterialNames] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    const loadItemSubCategories = async () => {
      try {
        const { data, error } = await supabase
          .from('inventory_item_subcategories')
          .select('id, inventory_type, parent_category, name, material_name, sort_order, is_active')
          .order('sort_order', { ascending: true, nullsFirst: false })
          .order('name', { ascending: true });
        if (error) throw error;
        if (!cancelled) setItemSubCategoryRows(data || []);
      } catch (error) {
        console.error('품목별 서브탭 불러오기 실패:', error);
        if (!cancelled) setItemSubCategoryRows([]);
      }
    };
    loadItemSubCategories();
    return () => { cancelled = true; };
  }, []);

  const compareCabinIdentifier = (a: any, b: any) => {
    const aText = String(a ?? '').trim();
    const bText = String(b ?? '').trim();
    const aNum = /^\d+$/.test(aText) ? Number(aText) : null;
    const bNum = /^\d+$/.test(bText) ? Number(bText) : null;
    if (aNum !== null && bNum !== null) return aNum - bNum;
    if (aNum !== null) return -1;
    if (bNum !== null) return 1;
    return aText.localeCompare(bText, 'ko', { numeric: true, sensitivity: 'base' });
  };

  const currentMaterialNames = useMemo(() => {
    let names: string[] = [];
    if (inventoryTab === '고정') {
      names = inventoryList.filter(item => {
        const cat = item.category || '';
        const { calDate, nextCalDate } = parseCalDates(item.sub_equipment);
        if (selectedFixedSubCategory === '전체 보기') return true;
        if (selectedFixedSubCategory === '교정') return Boolean(calDate || nextCalDate);
        if (selectedFixedSubCategory === 'VBT') return cat === 'VBT';
        return cat === selectedFixedSubCategory;
      }).map(item => String(item.name || '').trim()).filter(Boolean);
    } else if (inventoryTab === '소모성') {
      names = inventoryList.filter(item => item.type === '소모성' && item.category === selectedConsumableCategory)
        .map(item => String(item.name || '').trim()).filter(Boolean);
    } else {
      names = cabinInventoryList.filter(item => cleanSheetName(item.sheet_name) === selectedCabinSheet)
        .map(item => String(item.item || '').trim()).filter(Boolean);
    }
    const uniqueNames = Array.from(new Set(names));
    if (inventoryTab === 'CABIN') {
      const cabinItemsForSheet = cabinInventoryList
        .filter(item => cleanSheetName(item.sheet_name) === selectedCabinSheet)
        .slice()
        .sort((a, b) => compareCabinIdentifier(a.no, b.no));
      return cabinItemsForSheet
        .map(item => String(item.item || '').trim())
        .filter(Boolean)
        .filter((name, index, arr) => arr.indexOf(name) === index);
    }
    return uniqueNames.sort((a,b)=>a.localeCompare(b,'ko'));
  }, [inventoryTab, inventoryList, cabinInventoryList, selectedFixedSubCategory, selectedConsumableCategory, selectedCabinSheet]);

  const getCurrentItemSubCategoryContext = () => {
    // 등록창에서 관리창을 열었으면, 폼에서 선택한 서브 카테고리를 기준으로 자재명 카테고리를 관리합니다.
    const parentCategory = showInventorySheet && itemType !== 'CABIN'
      ? itemCategory
      : inventoryTab === '고정' ? selectedFixedSubCategory : inventoryTab === '소모성' ? selectedConsumableCategory : selectedCabinSheet;
    const type = showInventorySheet ? itemType : inventoryTab;
    return { type, parentCategory };
  };

  const refreshItemSubCategoryRows = async () => {
    const { data, error } = await supabase
      .from('inventory_item_subcategories')
      .select('id, inventory_type, parent_category, name, material_name, sort_order, is_active')
      .order('sort_order', { ascending: true, nullsFirst: false })
      .order('name', { ascending: true });
    if (error) throw error;
    setItemSubCategoryRows(data || []);
  };

  const handleOpenItemSubCategorySettings = async () => {
    if (!isAdmin) return showCenterToast('관리자만 자재명 설정을 변경할 수 있습니다.');

    if (inventoryTab === 'CABIN') {
      const parentCategory = selectedCabinSheet;
      const existingRows = itemSubCategoryRows.filter(
        row => row.inventory_type === 'CABIN' && row.parent_category === parentCategory && row.is_active !== false
      );

      if (existingRows.length === 0 && currentMaterialNames.length > 0) {
        try {
          const rows = currentMaterialNames.map((name, index) => ({
            inventory_type: 'CABIN',
            parent_category: parentCategory,
            name,
            material_name: name,
            sort_order: index,
            is_active: true
          }));
          const { error } = await supabase.from('inventory_item_subcategories').insert(rows);
          if (error) throw error;
          await refreshItemSubCategoryRows();
        } catch (error: any) {
          showCenterToast('CABIN 자재명 설정 초기화 실패: ' + (error?.message || '알 수 없는 오류'));
          return;
        }
      }
    }

    setNewItemSubCatName('');
    setNewItemSubCatMaterialNames([]);
    setEditingItemSubCatId(null);
    setIsItemSubCatModalOpen(true);
  };

  const handleAddItemSubCategory = async () => {
    if (!isAdmin) return showCenterToast('관리자만 자재 종류를 추가할 수 있습니다.');
    const name = newItemSubCatName.trim();
    if (!name) return showCenterToast('자재 종류 이름을 입력해주세요.');
    if (name === '전체 보기') return showCenterToast('전체 보기는 기본 항목이라 추가할 수 없습니다.');
    const { type, parentCategory } = getCurrentItemSubCategoryContext();
    if (currentItemSubCategoryOptions.includes(name)) return showCenterToast('이미 존재하는 자재 종류입니다.');
    try {
      const nextSortOrder = currentItemSubCategoryEntries.length > 0
        ? Math.max(...currentItemSubCategoryEntries.map(entry => entry.sortOrder)) + 1
        : 0;
      const rows = newItemSubCatMaterialNames.length > 0
        ? newItemSubCatMaterialNames.map((materialName) => ({ inventory_type:type, parent_category:parentCategory, name, material_name:materialName, sort_order:nextSortOrder, is_active:true }))
        : [{ inventory_type:type, parent_category:parentCategory, name, material_name:'', sort_order:nextSortOrder, is_active:true }];
      const { error } = await supabase.from('inventory_item_subcategories').insert(rows);
      if (error) throw error;
      await refreshItemSubCategoryRows();
      setSelectedItemSubCategory(name);
      setNewItemSubCatName('');
      setNewItemSubCatMaterialNames([]);
      showCenterToast('자재 종류가 추가되었습니다.');
    } catch (error:any) {
      showCenterToast('자재 종류 추가 실패: ' + (error?.message || '알 수 없는 오류'));
    }
  };

  const handleSaveItemSubCategoryEdit = async () => {
    if (!isAdmin || editingItemSubCatId === null) return;
    const newName = editingItemSubCatName.trim();
    if (!newName) return showCenterToast('자재 종류 이름을 입력해주세요.');
    if (newName === '전체 보기') return showCenterToast('전체 보기는 수정할 수 없습니다.');
    const { type, parentCategory } = getCurrentItemSubCategoryContext();
    try {
      const target = itemSubCategoryRows.find(row => row.id === editingItemSubCatId);
      if (!target) return;
      const targetEntry = currentItemSubCategoryEntries.find(entry => entry.name === target.name);
      const targetSortOrder = targetEntry?.sortOrder ?? 0;
      await supabase.from('inventory_item_subcategories').delete().eq('inventory_type',type).eq('parent_category',parentCategory).eq('name',target.name);
      const rows = editingItemSubCatMaterialNames.length > 0
        ? editingItemSubCatMaterialNames.map((materialName)=>({ inventory_type:type,parent_category:parentCategory,name:newName,material_name:materialName,sort_order:targetSortOrder,is_active:true }))
        : [{ inventory_type:type,parent_category:parentCategory,name:newName,material_name:'',sort_order:targetSortOrder,is_active:true }];
      const { error } = await supabase.from('inventory_item_subcategories').insert(rows);
      if (error) throw error;
      await refreshItemSubCategoryRows();
      setSelectedItemSubCategory(newName);
      setEditingItemSubCatId(null);
      setEditingItemSubCatName('');
      setEditingItemSubCatMaterialNames([]);
      showCenterToast('자재 종류가 수정되었습니다.');
    } catch (error:any) {
      showCenterToast('자재 종류 수정 실패: ' + (error?.message || '알 수 없는 오류'));
    }
  };

  const handleDeleteItemSubCategory = async (name: string) => {
    if (!isAdmin) return showCenterToast('관리자만 자재 종류를 삭제할 수 있습니다.');
    if (name === '전체 보기') return showCenterToast('전체 보기는 삭제할 수 없습니다.');
    showConfirm('자재 종류 삭제', `'${name}' 자재 종류를 삭제하시겠습니까?\n\n※ 실제 자재 데이터는 삭제되지 않습니다.`, async () => {
      const { type, parentCategory } = getCurrentItemSubCategoryContext();
      try {
        const { error } = await supabase.from('inventory_item_subcategories').delete().eq('inventory_type',type).eq('parent_category',parentCategory).eq('name',name);
        if (error) throw error;
        await refreshItemSubCategoryRows();
        setSelectedItemSubCategory('전체 보기');
        showCenterToast('자재 종류가 삭제되었습니다.');
      } catch (error:any) {
        showCenterToast('자재 종류 삭제 실패: ' + (error?.message || '알 수 없는 오류'));
      }
    });
  };

  const moveCurrentItemSubCategory = async (index: number, direction: -1 | 1) => {
    if (!isAdmin) return;
    const entries = [...currentItemSubCategoryEntries];
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= entries.length) return;

    [entries[index], entries[targetIndex]] = [entries[targetIndex], entries[index]];

    const { type, parentCategory } = getCurrentItemSubCategoryContext();

    try {
      for (let entryIndex = 0; entryIndex < entries.length; entryIndex++) {
        const entry = entries[entryIndex];
        const { error } = await supabase
          .from('inventory_item_subcategories')
          .update({ sort_order: entryIndex })
          .eq('inventory_type', type)
          .eq('parent_category', parentCategory)
          .eq('name', entry.name);
        if (error) throw error;
      }

      await refreshItemSubCategoryRows();
      if (selectedItemSubCategory === entries[index].name) {
        setSelectedItemSubCategory(entries[index].name);
      }
    } catch (error:any) {
      showCenterToast('자재 종류 순서 저장 실패: ' + (error?.message || '알 수 없는 오류'));
    }
  };

  const [itemType, setItemType] = useState<MainTab>('고정');
  const [itemCode, setItemCode] = useState('');
  const [itemName, setItemName] = useState('');
  const [itemSerialNo, setItemSerialNo] = useState('');
  const [itemCategory, setItemCategory] = useState('압력계');
  const [itemNameCategory, setItemNameCategory] = useState('');
  // '+ 새로'로 적는 중인 이름. null이면 목록에서 고르는 중입니다.
  const [newCategoryName, setNewCategoryName] = useState<string | null>(null);
  const [newKindName, setNewKindName] = useState<string | null>(null);
  const [newCabinSheetName, setNewCabinSheetName] = useState<string | null>(null);
  const [savingInventory, setSavingInventory] = useState(false);
  const savingInventoryRef = useRef(false);
  const [itemVbtType, setItemVbtType] = useState('');
  const [itemCalDate, setItemCalDate] = useState('');
  const [itemNextCalDate, setItemNextCalDate] = useState('');
  const [itemNeedsCalibration, setItemNeedsCalibration] = useState<boolean>(false);
  const [itemQuantity, setItemQuantity] = useState<number>(1);
  const [itemUnit, setItemUnit] = useState('대');
  const [itemMinQty, setItemMinQty] = useState<number>(0);
  const [itemLocation, setItemLocation] = useState('장비실 A');

  // 기자재/소모성 자재 추가 입고 처리
  const [inboundItem, setInboundItem] = useState<any | null>(null);
  const [inboundQty, setInboundQty] = useState<number>(1);
  const [inboundMemo, setInboundMemo] = useState('');
  const [inboundSubmitting, setInboundSubmitting] = useState(false);
  const [stockFilter, setStockFilter] = useState<'전체' | StockStatus>('전체');
  const [disposeItem, setDisposeItem] = useState<any | null>(null);
  const [disposeQty, setDisposeQty] = useState<number>(1);
  const [disposeReason, setDisposeReason] = useState('');
  const [disposeMemo, setDisposeMemo] = useState('');
  const [disposeSubmitting, setDisposeSubmitting] = useState(false);
  const [minQtyItem, setMinQtyItem] = useState<any | null>(null);
  const [minQtyInput, setMinQtyInput] = useState<number>(0);
  const [minQtySaving, setMinQtySaving] = useState(false);

  const [cabinSheetName, setCabinSheetName] = useState('');
  const [cabinLocationSection, setCabinLocationSection] = useState('');
  const [cabinMakerModel, setCabinMakerModel] = useState('');
  const [cabinSerialNo, setCabinSerialNo] = useState('');
  const [cabinCertNo, setCabinCertNo] = useState('');
  const [cabinCalibrationDate, setCabinCalibrationDate] = useState('');

  const currentItemSubCategoryEntries = useMemo(() => {
    const activeType = showInventorySheet ? itemType : inventoryTab;
    const parentCategory = showInventorySheet && itemType !== 'CABIN'
      ? itemCategory
      : activeType === '고정' ? selectedFixedSubCategory : activeType === '소모성' ? selectedConsumableCategory : selectedCabinSheet;
    const rows = itemSubCategoryRows.filter(row => row.inventory_type === activeType && row.parent_category === parentCategory && row.is_active !== false);

    if (inventoryTab === 'CABIN' && rows.length === 0) {
      return currentMaterialNames.map((name, index) => ({
        name,
        materialNames: [name],
        id: `cabin-material-${index}`,
        sortOrder: index
      }));
    }

    const map = new Map<string, { name:string; materialNames:string[]; id:any; sortOrder:number }>();
    rows.forEach(row => {
      const name = String(row.name || '').trim();
      if (!name) return;
      if (!map.has(name)) map.set(name, { name, materialNames: [], id: row.id, sortOrder: Number(row.sort_order ?? 0) });
      const materialName = String(row.material_name || '').trim();
      if (materialName && currentMaterialNames.includes(materialName)) {
        const entry = map.get(name)!;
        if (!entry.materialNames.includes(materialName)) entry.materialNames.push(materialName);
      }
    });
    return Array.from(map.values()).sort((a,b)=>a.sortOrder - b.sortOrder || a.name.localeCompare(b.name,'ko'));
  }, [itemSubCategoryRows, inventoryTab, selectedFixedSubCategory, selectedConsumableCategory, selectedCabinSheet, currentMaterialNames, showInventorySheet, itemType, itemCategory]);

  const currentItemSubCategoryOptions = currentItemSubCategoryEntries.map(entry => entry.name);

  useEffect(() => {
    // 등록창을 여는 동안에는 목록 화면의 선택값을 등록 폼 기준으로 초기화하지 않습니다.
    if (showInventorySheet) return;
    if (selectedItemSubCategory !== '전체 보기' && !currentItemSubCategoryOptions.includes(selectedItemSubCategory)) {
      setSelectedItemSubCategory('전체 보기');
    }
  }, [currentItemSubCategoryOptions, selectedItemSubCategory, showInventorySheet]);


  const getCurrentSubCategories = () => {
    if (inventoryTab === '고정') return fixedSubCategories;
    if (inventoryTab === '소모성') return consumableSubCategories;
    return [];
  };

  const setCurrentSubCategories = (list: string[]) => {
    if (inventoryTab === '고정') setFixedSubCategories(list);
    else if (inventoryTab === '소모성') setConsumableSubCategories(list);
  };

  const moveCurrentSubCategory = async (index: number, direction: -1 | 1) => {
    const list = [...getCurrentSubCategories()];
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= list.length) return;
    [list[index], list[targetIndex]] = [list[targetIndex], list[index]];
    try {
      if (inventoryTab === '고정' || inventoryTab === '소모성') {
        await persistSubCategories(inventoryTab, list);
      }
      setCurrentSubCategories(list);
    } catch (error: any) {
      showCenterToast('서브 카테고리 순서 저장 실패: ' + (error?.message || '알 수 없는 오류'));
    }
  };

  const moveCabinSheet = async (index: number, direction: -1 | 1) => {
    const list = [...customCabinSheets];
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= list.length) return;
    [list[index], list[targetIndex]] = [list[targetIndex], list[index]];
    try {
      await persistSubCategories('CABIN', list);
      setCustomCabinSheets(list);
    } catch (error: any) {
      showCenterToast('CABIN 서브탭 순서 저장 실패: ' + (error?.message || '알 수 없는 오류'));
    }
  };

  const getCurrentSelectedCategory = () => {
    if (inventoryTab === '고정') return selectedFixedSubCategory;
    if (inventoryTab === '소모성') return selectedConsumableCategory;
    return `${selectedCabinSheet} - ${selectedCabinTextSubTag}`;
  };

  const setCurrentSelectedCategory = (val: string) => {
    if (inventoryTab === '고정') setSelectedFixedSubCategory(val);
    else if (inventoryTab === '소모성') setSelectedConsumableCategory(val);
  };

  const handleCalibrationDateChange = (value: string) => {
    setItemCalDate(value);
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      setItemNextCalDate('');
      return;
    }
    const [year, month, day] = value.split('-').map(Number);
    const nextDate = new Date(year + 1, month - 1, day);
    // 윤년 2월 29일 등 다음 해에 존재하지 않는 날짜는 해당 월의 마지막 날로 맞춥니다.
    if (nextDate.getMonth() !== month - 1) nextDate.setDate(0);
    setItemNextCalDate(`${nextDate.getFullYear()}-${String(nextDate.getMonth() + 1).padStart(2, '0')}-${String(nextDate.getDate()).padStart(2, '0')}`);
  };

  // category: 카테고리(또는 CABIN Sheet) 안에서 등록을 누르면 그 값이 미리 선택됩니다.
  const handleOpenInventoryCreate = (category = '') => {
    if (!isAdmin) return showCenterToast('관리자만 자재를 등록할 수 있습니다.');
    setEditingItem(null);
    setItemType(inventoryTab);
    // 일반 자재는 임의 자재코드를 생성하지 않습니다.
    // 연결된 자재명 카테고리(예: 몽키)는 저장 시 내부 code 값으로 사용합니다.
    setItemCode('');
    setItemName('');
    setItemSerialNo('');
    setItemVbtType('');
    setItemCalDate('');
    setItemNextCalDate('');
    setItemNeedsCalibration(false);
    // '전체 보기'와 '교정 대상'은 모아 보는 화면일 뿐 실제 카테고리가 아닙니다.
    const isRealCategory = category !== '교정' && getCurrentSubCategories().includes(category);
    setItemCategory(isRealCategory ? category : '');
    setItemNameCategory(isRealCategory && selectedItemSubCategory !== '전체 보기' ? selectedItemSubCategory : '');
    setItemQuantity(1);
    setItemMinQty(0);
    resetNewNames();

    setCabinSheetName(inventoryTab === 'CABIN' ? category : '');
    setCabinLocationSection('');
    setCabinMakerModel('');
    setCabinSerialNo('');
    setCabinCertNo('');
    setCabinCalibrationDate('');

    setShowMoreFields(false);
    setShowInventorySheet(true);
  };

  const resetNewNames = () => { setNewCategoryName(null); setNewKindName(null); setNewCabinSheetName(null); };

  const kindOfMaterial = (type: string, category: string, name: string) => String(itemSubCategoryRows.find(row =>
    row.inventory_type === type && row.parent_category === category && String(row.material_name || '').trim() === name.trim() && row.is_active !== false
  )?.name || '');

  const handleOpenInventoryEdit = (item: any) => {
    if (!isAdmin) return showCenterToast('관리자만 자재 정보를 수정할 수 있습니다.');
    setEditingItem(item);
    resetNewNames();
    setItemType(item.type as MainTab);

    if (item.type === 'CABIN') {
      setItemCode(item.no || '');
      setItemName(item.item || '');
      setCabinSheetName(cleanSheetName(item.sheet_name || ''));
      setCabinLocationSection(item.location_or_section || '');
      setCabinMakerModel(item.maker_model || '');
      setCabinSerialNo(item.serial_number || '');
      setCabinCertNo(item.cert_no || '');
      setCabinCalibrationDate(item.calibration_date || '');
    } else {
      setItemCode(item.code || '');
      setItemName(item.name);
      setItemSerialNo(item.serial_number || '');
      setItemCategory(item.category);
      setItemNameCategory(kindOfMaterial(item.type, item.category, String(item.name || '')));
      setItemVbtType(item.vbt_type || '');
      const { calDate, nextCalDate } = parseCalDates(item.sub_equipment);
      setItemCalDate(calDate);
      setItemNextCalDate(nextCalDate);
      setItemNeedsCalibration(Boolean(calDate || nextCalDate));
      setItemQuantity(item.quantity);
      setItemUnit(item.unit);
      setItemMinQty(item.min_quantity || 0);
      setItemLocation(item.location);
    }
    setShowMoreFields(true);
    setShowInventorySheet(true);
  };

  const closeInventorySheet = () => {
    setShowInventorySheet(false);
    if (inventoryDirtyRef.current) { inventoryDirtyRef.current = false; void fetchInventory(); }
    if (cabinDirtyRef.current) { cabinDirtyRef.current = false; void fetchCabinInventory(); }
  };

  // 자재명에 걸린 종류 연결을 정리합니다. 종류의 마지막 연결이면 종류 이름은 남겨 둡니다.
  const unlinkMaterial = async (type: string, category: string, name: string, keepKind = '') => {
    const inCategory = itemSubCategoryRows.filter(row => row.inventory_type === type && row.parent_category === category);
    const targets = inCategory.filter(row => String(row.material_name || '').trim() === name.trim() && row.name !== keepKind);
    for (const row of targets) {
      const isLast = !inCategory.some(other => other.name === row.name && other.id !== row.id);
      const table = supabase.from('inventory_item_subcategories');
      const { error } = isLast ? await table.update({ material_name: '' }).eq('id', row.id) : await table.delete().eq('id', row.id);
      if (error) throw error;
    }
    return targets.length > 0;
  };

  // 자재를 저장한 뒤 종류 연결을 맞춥니다. 이름·카테고리·종류를 바꾸면 옛 연결도 함께 정리합니다.
  const syncMaterialKind = async (type: string, category: string, name: string, kind: string, before: any | null) => {
    let changed = false;
    const inCategory = itemSubCategoryRows.filter(row => row.inventory_type === type && row.parent_category === category);
    const sameKind = inCategory.filter(row => row.name === kind);

    if (before) {
      const oldName = String(before.name || '').trim();
      const oldCategory = String(before.category || '');
      const moved = oldName !== name || oldCategory !== category;
      const oldKind = kindOfMaterial(type, oldCategory, oldName);
      const othersUseOldName = inventoryList.some(item => item.id !== before.id && item.type === type && item.category === oldCategory && String(item.name || '').trim() === oldName);
      // 이름만 바꾼 경우에는 연결 행의 이름만 고쳐 순서와 종류를 그대로 둡니다.
      const renameRow = oldName !== name && oldCategory === category && kind && !othersUseOldName
        ? sameKind.find(row => String(row.material_name || '').trim() === oldName) : undefined;
      if (renameRow && !sameKind.some(row => String(row.material_name || '').trim() === name)) {
        const { error } = await supabase.from('inventory_item_subcategories').update({ material_name: name }).eq('id', renameRow.id);
        if (error) throw error;
        return true;
      }
      if (moved ? !othersUseOldName : oldKind !== kind) changed = await unlinkMaterial(type, oldCategory, oldName, moved ? '' : kind);
    }

    if (kind && !sameKind.some(row => String(row.material_name || '').trim() === name && row.is_active !== false)) {
      const orderOf = (rows: any[]) => rows.reduce((max, row) => Math.max(max, Number(row.sort_order || 0)), -1);
      const { error } = await supabase.from('inventory_item_subcategories').insert([{
        inventory_type: type, parent_category: category, name: kind, material_name: name,
        sort_order: sameKind.length ? orderOf(sameKind) : orderOf(inCategory) + 1, is_active: true,
      }]);
      if (error) throw error;
      changed = true;
    }
    return changed;
  };

  const handleSubmitInventory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return showCenterToast('관리자 권한이 필요합니다.');
    if (savingInventoryRef.current) return;
    savingInventoryRef.current = true;
    setSavingInventory(true);
    try {
      await saveInventory(e);
    } finally {
      savingInventoryRef.current = false;
      setSavingInventory(false);
    }
  };

  const saveInventory = async (e: React.FormEvent) => {
    const submitter = (e.nativeEvent as any)?.submitter as HTMLButtonElement | undefined;
    const keepOpen = submitter?.dataset?.keep === '1' && !editingItem;

    try {
      if (itemType === 'CABIN') {
        const sheetName = cleanSheetName(newCabinSheetName ?? cabinSheetName);
        if (!sheetName) return showCenterToast('Sheet를 선택하거나 새로 적어주세요.');
        const cabinPayload = {
          sheet_name: sheetName,
          location_or_section: cabinLocationSection.trim(),
          no: itemCode.trim(),
          item: itemName.trim(),
          maker_model: cabinMakerModel.trim(),
          serial_number: cabinSerialNo.trim(),
          cert_no: cabinCertNo.trim(),
          calibration_date: cabinCalibrationDate.trim() || null,
        };

        if (editingItem) {
          const { error } = await supabase.from('cabin_inventory').update(cabinPayload).eq('id', editingItem.id);
          if (error) throw error;
          showCenterToast('CABIN 자재 정보가 수정되었습니다.');
        } else {
          const { error } = await supabase.from('cabin_inventory').insert([cabinPayload]);
          if (error) throw error;
          showCenterToast('신규 CABIN 자재가 등록되었습니다.');
        }
        if (!customCabinSheets.includes(sheetName)) setCustomCabinSheets(prev => [...prev, sheetName]);
        setCabinSheetName(sheetName);
        setNewCabinSheetName(null);
        if (keepOpen) cabinDirtyRef.current = true; else { cabinDirtyRef.current = false; await fetchCabinInventory(); }
      } else {
        const subEquipValue = itemType === '고정' && itemNeedsCalibration && itemCalDate.trim()
          ? (itemNextCalDate.trim() ? `${itemCalDate.trim()} | ${itemNextCalDate.trim()}` : itemCalDate.trim())
          : null;
        if (itemType === '고정' && itemNeedsCalibration && !itemCalDate.trim()) {
          setShowMoreFields(true);
          return showCenterToast('교정관리가 필요한 자재는 교정일자를 입력해주세요.');
        }

        const materialName = itemName.trim();
        const category = (newCategoryName ?? itemCategory).trim();
        const kind = (newKindName ?? itemNameCategory).trim();
        if (!materialName) return showCenterToast('자재명을 입력해주세요.');
        if (!category) return showCenterToast('카테고리를 선택하거나 새로 적어주세요.');
        if ((newCategoryName !== null && ['전체 보기', '교정', '교정 대상'].includes(category)) || kind === '전체 보기') {
          return showCenterToast('기본 항목 이름은 새로 만들 수 없습니다.');
        }

        const categoryList = itemType === '고정' ? fixedSubCategories : consumableSubCategories;
        if (newCategoryName !== null) {
          if (!categoryList.includes(category)) {
            const { error } = await supabase.from('inventory_subcategories').insert([{ inventory_type: itemType, name: category, sort_order: categoryList.length }]);
            // 23505: 다른 관리자가 먼저 만든 경우 그대로 사용합니다.
            if (error && error.code !== '23505') throw error;
            (itemType === '고정' ? setFixedSubCategories : setConsumableSubCategories)(prev => prev.includes(category) ? prev : [...prev, category]);
          }
          setItemCategory(category);
          setNewCategoryName(null);
        }

        const payload = {
          type: itemType,
          // 연결된 자재명 카테고리가 있으면 해당 이름을 code로 사용합니다.
          // 임의 번호는 생성하지 않으며, 기존 자재 수정 시에는 기존 code를 보존합니다.
          code: String(
            kind ||
            editingItem?.code ||
            itemCode.trim() ||
            materialName
          ),
          name: materialName,
          serial_number: itemSerialNo.trim() || null,
          category,
          vbt_type: itemType === '고정' ? (itemVbtType || null) : null,
          sub_equipment: itemType === '고정' ? subEquipValue : null,
          quantity: itemQuantity,
          initial_quantity: editingItem?.initial_quantity ?? itemQuantity,
          unit: itemUnit,
          min_quantity: itemMinQty,
          location: itemLocation,
          updated_at: new Date().toISOString()
        };

        if (editingItem) {
          const { error } = await supabase.from('inventory').update(payload).eq('id', editingItem.id);
          if (error) throw error;
          showCenterToast('자재 정보가 수정되었습니다.');
        } else {
          const { error } = await supabase.from('inventory').insert([payload]);
          if (error) throw error;
          showCenterToast('신규 자재가 등록되었습니다.');
        }
        if (keepOpen) inventoryDirtyRef.current = true; else { inventoryDirtyRef.current = false; await fetchInventory(); }
        setItemNameCategory(kind);
        setNewKindName(null);
        try {
          if (await syncMaterialKind(itemType, category, materialName, kind, editingItem)) await refreshItemSubCategoryRows();
        } catch (linkError: any) {
          // 자재는 이미 저장됐으므로 다시 저장해 중복 등록되지 않게 구분해서 알립니다.
          showCenterToast('자재는 저장됐지만 종류 연결에 실패했습니다: ' + (linkError?.message || '알 수 없는 오류'));
        }
      }

      if (keepOpen) {
        // 같은 구분/카테고리/단위/위치는 유지하고 입력값만 비웁니다.
        setItemName('');
        setItemSerialNo('');
        setItemCode('');
        setItemQuantity(1);
        setCabinSerialNo('');
        setCabinCertNo('');
        setCabinCalibrationDate('');
      } else {
        closeInventorySheet();
      }
    } catch (err: any) {
      showCenterToast('데이터베이스 저장 실패: ' + err.message);
    }
  };

  const handleDeleteInventory = async (item: any) => {
    if (!isAdmin) return showCenterToast('관리자만 삭제할 수 있습니다.');
    showConfirm('자재 삭제', '정말로 이 자재를 삭제하시겠습니까?', async () => {
      const targetTableName = item.type === 'CABIN' ? 'cabin_inventory' : 'inventory';

      try {
        const { error } = await supabase.from(targetTableName).delete().eq('id', item.id);
        if (error) throw error;

        setShowInventorySheet(false);
        showCenterToast('자재가 삭제되었습니다.');
        if (item.type === 'CABIN') {
          await fetchCabinInventory();
        } else {
          await fetchInventory();
          const stillUsed = inventoryList.some(other => other.id !== item.id && other.type === item.type && other.category === item.category && String(other.name || '').trim() === String(item.name || '').trim());
          if (!stillUsed && await unlinkMaterial(item.type, item.category, String(item.name || ''))) await refreshItemSubCategoryRows();
        }
      } catch (err: any) {
        showCenterToast('삭제 실패: ' + err.message);
      }
    });
  };

  const isCalibrationItem = (item: any) => {
    if (!item) return false;
    const { calDate, nextCalDate } = parseCalDates(item.sub_equipment);
    return item.category === '교정' || Boolean(item.calibration_date || calDate || nextCalDate);
  };

  const handleOpenDisposeModal = (item: any) => {
    if (!isAdmin) return showCenterToast('관리자만 폐기를 처리할 수 있습니다.');
    if (!item || (item.type !== '고정' && item.type !== '소모성')) return;
    if (Number(item.quantity || 0) < 1) return showCenterToast('보유수량이 없어 폐기할 수 없습니다.');
    setDisposeItem(item);
    setDisposeQty(1);
    setDisposeReason('');
    setDisposeMemo('');
  };

  const handleSubmitDispose = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || !disposeItem || disposeSubmitting) return;
    const qty = Number(disposeQty);
    const currentQty = Number(disposeItem.quantity || 0);
    if (!Number.isInteger(qty) || qty < 1) return showCenterToast('폐기 수량은 1 이상의 정수로 입력해주세요.');
    if (qty > currentQty) return showCenterToast(`보유수량(${currentQty})보다 많이 폐기할 수 없습니다.`);
    if (!disposeReason) return showCenterToast('폐기 사유를 선택해주세요.');

    setDisposeSubmitting(true);
    const operationAt = new Date().toISOString();
    let stockUpdated = false;
    let flowApplied = false;
    try {
      const flowUpdate: Record<string, any> = {
        quantity: currentQty - qty,
        updated_at: operationAt,
        disposed_total: Number(disposeItem.disposed_total || 0) + qty,
      };
      if (disposeItem.type === '고정' && disposeItem.initial_quantity !== null && disposeItem.initial_quantity !== undefined && Number.isFinite(Number(disposeItem.initial_quantity))) {
        flowUpdate.initial_quantity = Math.max(0, Number(disposeItem.initial_quantity) - qty);
      }
      let { data: updatedRows, error: inventoryError } = await supabase
        .from('inventory')
        .update(flowUpdate)
        .eq('id', disposeItem.id)
        .eq('quantity', currentQty)
        .select('id, quantity');
      if (inventoryError && /disposed_total|schema cache|column/i.test(String(inventoryError.message))) {
        const retry = await supabase
          .from('inventory')
          .update({ quantity: currentQty - qty, updated_at: operationAt })
          .eq('id', disposeItem.id)
          .eq('quantity', currentQty)
          .select('id, quantity');
        updatedRows = retry.data;
        inventoryError = retry.error;
        showCenterToast('안내: 누적 폐기 컬럼(disposed_total)이 없어 수량만 반영했습니다. SQL을 실행해 주세요.');
      } else if (!inventoryError) {
        flowApplied = true;
      }
      if (inventoryError) throw inventoryError;
      if (!updatedRows || updatedRows.length === 0) {
        showCenterToast('보유수량이 변경되었습니다. 목록을 새로고침한 후 다시 폐기해주세요.');
        await fetchInventory();
        return;
      }
      stockUpdated = true;

      const memoText = `${disposeReason}${disposeMemo.trim() ? ` / ${disposeMemo.trim()}` : ''}`;
      const { error: logError } = await supabase.from('inventory_logs').insert([{
        inventory_id: disposeItem.id,
        item_code: disposeItem.code || null,
        item_name: disposeItem.name || disposeItem.item || null,
        type: '폐기',
        quantity: qty,
        worker_name: currentUser?.name || '작업자',
        issued_by: currentUser?.name || '작업자',
        returned_by: null,
        memo: memoText,
        is_new: true,
        created_at: operationAt,
      }]);
      if (logError) {
        const rollback: Record<string, any> = { quantity: currentQty, updated_at: new Date().toISOString() };
        if (flowApplied) {
          rollback.disposed_total = Number(disposeItem.disposed_total || 0);
          if (disposeItem.type === '고정' && disposeItem.initial_quantity !== null && disposeItem.initial_quantity !== undefined) rollback.initial_quantity = Number(disposeItem.initial_quantity);
        }
        await supabase.from('inventory').update(rollback).eq('id', disposeItem.id).eq('quantity', currentQty - qty);
        throw logError;
      }
      showCenterToast(`${disposeItem.name || disposeItem.item || '자재'} ${qty}${disposeItem.unit || 'EA'} 폐기가 완료되었습니다.`);
      setDisposeItem(null);
      await fetchInventory();
      await fetchInventoryLogs();
    } catch (err: any) {
      showCenterToast('폐기 처리 실패: ' + (err?.message || '알 수 없는 오류'));
      if (stockUpdated) await fetchInventory();
    } finally {
      setDisposeSubmitting(false);
    }
  };

  const handleSubmitMinQty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || !minQtyItem || minQtySaving) return;
    const value = Number(minQtyInput);
    if (!Number.isInteger(value) || value < 0) return showCenterToast('최소 보유수량은 0 이상의 정수로 입력해주세요.');
    setMinQtySaving(true);
    try {
      const { error } = await supabase.from('inventory').update({ min_quantity: value, updated_at: new Date().toISOString() }).eq('id', minQtyItem.id);
      if (error) throw error;
      showCenterToast(`최소 보유수량이 ${value}${minQtyItem.unit || 'EA'}로 저장되었습니다.`);
      setMinQtyItem(null);
      await fetchInventory();
    } catch (err: any) {
      showCenterToast('저장 실패: ' + (err?.message || '알 수 없는 오류'));
    } finally {
      setMinQtySaving(false);
    }
  };

  const handleOpenInboundModal = (item: any) => {
    if (!isAdmin) return showCenterToast('관리자만 자재 입고를 처리할 수 있습니다.');
    if (!item || (item.type !== '고정' && item.type !== '소모성')) return;
    setInboundItem(item);
    setInboundQty(1);
    setInboundMemo('');
  };

  const handleSubmitInbound = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || !inboundItem || inboundSubmitting) return;
    const quantityToAdd = Number(inboundQty);
    if (!Number.isInteger(quantityToAdd) || quantityToAdd < 1) {
      showCenterToast('입고 수량은 1 이상의 정수로 입력해주세요.');
      return;
    }

    setInboundSubmitting(true);
    const operationAt = new Date().toISOString();
    const currentQty = Number(inboundItem.quantity || 0);
    let stockUpdated = false;
    let inboundLogCreated = false;
    let flowApplied = false;
    try {
      // 누적 입고(received_total)를 함께 기록해야 소모성 사용량을 정확히 계산할 수 있습니다.
      // 기자재는 최초 보유수량(= 총 보유 대수)도 함께 늘려 반납 한도가 맞도록 합니다.
      const flowUpdate: Record<string, any> = {
        quantity: currentQty + quantityToAdd,
        updated_at: operationAt,
        received_total: Number(inboundItem.received_total || 0) + quantityToAdd,
      };
      if (inboundItem.type === '고정' && Number.isFinite(Number(inboundItem.initial_quantity)) && inboundItem.initial_quantity !== null) {
        flowUpdate.initial_quantity = Number(inboundItem.initial_quantity) + quantityToAdd;
      }
      let { data: updatedRows, error: inventoryError } = await supabase
        .from('inventory')
        .update(flowUpdate)
        .eq('id', inboundItem.id)
        .eq('quantity', currentQty)
        .select('id, quantity');
      if (inventoryError && /received_total|schema cache|column/i.test(String(inventoryError.message))) {
        // 아직 SQL(received_total 컬럼)을 실행하지 않은 경우 기존 방식으로 처리합니다.
        const retry = await supabase
          .from('inventory')
          .update({ quantity: currentQty + quantityToAdd, updated_at: operationAt })
          .eq('id', inboundItem.id)
          .eq('quantity', currentQty)
          .select('id, quantity');
        updatedRows = retry.data;
        inventoryError = retry.error;
        showCenterToast('안내: 누적 입고 컬럼(received_total)이 없어 수량만 반영했습니다. SQL을 실행해 주세요.');
      } else if (!inventoryError) {
        flowApplied = true;
      }
      if (inventoryError) throw inventoryError;
      if (!updatedRows || updatedRows.length === 0) {
        showCenterToast('보유수량이 변경되었습니다. 목록을 새로고침한 후 다시 입고해주세요.');
        await fetchInventory();
        return;
      }
      stockUpdated = true;

      const { error: logError } = await supabase.from('inventory_logs').insert([{
        inventory_id: inboundItem.id,
        item_code: inboundItem.code || null,
        item_name: inboundItem.name || inboundItem.item || null,
        type: '입고',
        quantity: quantityToAdd,
        worker_name: currentUser?.name || '작업자',
        issued_by: currentUser?.name || '작업자',
        returned_by: null,
        memo: inboundMemo.trim() || null,
        is_new: true,
        created_at: operationAt,
      }]);
      if (logError) throw logError;
      inboundLogCreated = true;

      showCenterToast(`${inboundItem.name || inboundItem.item || '자재'} ${quantityToAdd}${inboundItem.unit || 'EA'} 입고가 완료되었습니다.`);
      setInboundItem(null);
      await fetchInventory();
      await fetchInventoryLogs();
    } catch (err: any) {
      if (stockUpdated && !inboundLogCreated) {
        // 이력 저장에 실패한 경우 수량이 중복 반영되지 않도록 가능한 범위에서 원상 복구합니다.
        const rollback: Record<string, any> = { quantity: currentQty, updated_at: new Date().toISOString() };
        if (flowApplied) {
          rollback.received_total = Number(inboundItem.received_total || 0);
          if (inboundItem.type === '고정' && inboundItem.initial_quantity !== null && inboundItem.initial_quantity !== undefined) rollback.initial_quantity = Number(inboundItem.initial_quantity);
        }
        await supabase.from('inventory')
          .update(rollback)
          .eq('id', inboundItem.id)
          .eq('quantity', currentQty + quantityToAdd);
      }
      showCenterToast('입고 처리 실패: ' + (err?.message || '알 수 없는 오류'));
      await fetchInventory();
    } finally {
      setInboundSubmitting(false);
    }
  };

  // 시리얼별로 1개씩 등록한 기자재만 교체 여부를 구분합니다. CABIN과 여러 개 묶음은 기존 창을 씁니다.
  const usesCalibrationReturn = (item: any) => item?.type === '고정' && Number(item.initial_quantity ?? 1) === 1;

  const handleOpenLogModal = (item: any, type: string) => {
    if (item.type === '소모성' && (type === '반납' || type === '교정 반입')) {
      showCenterToast('소모성 자재는 반납 프로세스가 존재하지 않습니다.');
      return;
    }
    if ((type === '반납' || type === '교정 반입') && item.type !== '소모성') {
      const currentQty = Number(item.quantity || 0);
      const initialQty = Number(item.initial_quantity);
      if (Number.isFinite(initialQty) && initialQty >= 0 && currentQty >= initialQty) {
        showCenterToast(`현재 보유수량이 최초 보유수량(${initialQty} ${item.unit || 'EA'})과 같습니다. 이미 반납이 완료된 자재입니다.`);
        return;
      }
    }
    if (type === '교정 반입' && usesCalibrationReturn(item)) { setCalibrationReturnItem(item); return; }
    setTargetItem(item);
    setLogType(type);
    setLogQty(1);
    setLogHasIssue(false);
    setLogMemo('');
    setShowLogSheet(true);
  };

  const handleSubmitLog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetItem || logSubmitting) return;
    if (logType === '소모성 사용' && !isAdmin) return showCenterToast('관리자만 사용을 처리할 수 있습니다.');

    setLogSubmitting(true);
    try {
      const qtyChange = Number(logQty);
      if (qtyChange <= 0) {
        showCenterToast('수량은 1 이상이어야 합니다.');
        return;
      }
      if ((logType === '불출' || logType === '소모성 사용') && targetItem.type !== 'CABIN' && !logMemo.trim()) {
        showCenterToast('사용처(호선·구역·용도)를 선택하거나 메모를 입력해주세요.');
        return;
      }
      const operationAt = new Date().toISOString();
      if (targetItem.type === 'CABIN' && (logType === '교정 반출' || logType === '교정 반입')) {
        const { error } = await supabase.from('inventory_logs').insert([{
          inventory_id: targetItem.id,
          item_code: targetItem.no || targetItem.code || null,
          item_name: targetItem.item || targetItem.name || 'CABIN 품목',
          type: logType,
          quantity: 1,
          worker_name: currentUser?.name || '작업자',
          issued_by: logType === '교정 반출' ? (currentUser?.name || '작업자') : null,
          returned_by: logType === '교정 반입' ? (currentUser?.name || '작업자') : null,
          memo: logMemo.trim() || null,
          batch_id: null,
          is_new: true,
          created_at: operationAt
        }]);
        if (error) throw error;
        showCenterToast(`CABIN ${logType} 기록이 저장되었습니다.`);
        setShowLogSheet(false);
        await fetchInventoryLogs();
        return;
      }
const operationBatchId = typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `LOG-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

      let currentQty = targetItem.quantity || 0;
      let newQty = currentQty;

      if (logType === '불출' || logType === '교정 반출' || logType === '소모성 사용') {
        if (currentQty < qtyChange) {
          showCenterToast('현재 보유 재고보다 불출(사용) 수량이 많습니다.');
          return;
        }
        newQty = currentQty - qtyChange;
      } else if (logType === '반납' || logType === '교정 반입') {
        const initialQty = Number(targetItem.initial_quantity);
        if (!Number.isFinite(initialQty) || initialQty < 0) {
          showCenterToast('최초 보유수량이 등록되지 않은 자재입니다. 관리자에게 최초 보유수량을 확인해주세요.');
          return;
        }
        if (currentQty + qtyChange > initialQty) {
          showCenterToast(`반납 후 수량이 최초 보유수량(${initialQty} ${targetItem.unit || 'EA'})을 초과할 수 없습니다.`);
          return;
        }
        newQty = currentQty + qtyChange;
      }

      let openIssueLogForReturn: any | null = null;
      if (logType === '반납' || logType === '교정 반입') {
        const { data: openBatchItem, error: openBatchItemError } = await supabase
          .from('inventory_batch_items')
          .select('batch_id, inventory_id, quantity, issued_by, issued_at, memo')
          .eq('inventory_id', targetItem.id)
          .eq('inventory_type', '고정')
          .eq('status', 'ISSUED')
          .order('issued_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (openBatchItemError) throw openBatchItemError;

        if (openBatchItem?.batch_id) {
          const { data: batchLog, error: batchLogError } = await supabase
            .from('inventory_logs')
            .select('id, item_name, quantity, type, worker_name, issued_by, returned_by, memo, batch_id, created_at')
            .eq('batch_id', openBatchItem.batch_id)
            .in('type', ['불출', '교정 반출'])
            .not('type', 'ilike', '%반납완료%')
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          if (batchLogError) throw batchLogError;
          openIssueLogForReturn = batchLog;
        }

        if (!openIssueLogForReturn) {
          const { data: openIssueLog, error: openIssueLogError } = await supabase
            .from('inventory_logs')
            .select('id, item_name, quantity, type, worker_name, issued_by, returned_by, memo, batch_id, created_at')
            .eq('inventory_id', targetItem.id)
            .in('type', ['불출', '교정 반출'])
            .not('type', 'ilike', '%반납완료%')
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();

          if (openIssueLogError) throw openIssueLogError;
          openIssueLogForReturn = openIssueLog;
        }

        if (!openIssueLogForReturn) {
          showCenterToast('반납 처리할 미반납 불출 이력을 찾을 수 없습니다. 먼저 불출 이력을 확인해주세요.');
          return;
        }
        if (qtyChange > Number(openIssueLogForReturn.quantity || 0)) {
          showCenterToast(`반납 수량은 해당 불출 수량(${openIssueLogForReturn.quantity} ${targetItem.unit || 'EA'})을 초과할 수 없습니다.`);
          return;
        }
      }

      let updateQuery = supabase
        .from('inventory')
        .update({ quantity: newQty, updated_at: operationAt })
        .eq('id', targetItem.id);

      if (logType === '반납' || logType === '교정 반입') {
        updateQuery = updateQuery.lte('quantity', Number(targetItem.initial_quantity) - qtyChange);
      } else {
        // 창을 열어 둔 사이 다른 사람이 가져갔으면 덮어쓰지 않습니다.
        updateQuery = updateQuery.eq('quantity', currentQty);
      }

      const { data: updatedRows, error: invError } = await updateQuery.select('id, quantity');

      if (invError) throw invError;
      if (logType !== '반납' && logType !== '교정 반입' && !updatedRows?.length) {
        showCenterToast('그 사이 보유수량이 변경되었습니다. 새 수량을 확인한 후 다시 등록해주세요.');
        setShowLogSheet(false);
        await fetchInventory();
        return;
      }
      if ((logType === '반납' || logType === '교정 반입') && (!updatedRows || updatedRows.length === 0)) {
        showCenterToast(`반납 후 수량이 최초 보유수량(${targetItem.initial_quantity} ${targetItem.unit || 'EA'})을 초과할 수 없습니다.`);
        return;
      }

      let finalLogType = logType === '소모성 사용' ? '소모성 사용' : logType;
      if (logType === '반납' || logType === '교정 반입') {
        finalLogType = logType === '교정 반입' ? (logHasIssue ? '교정 반입, 이상알림' : '교정 반입') : (logHasIssue ? '불출, 반납완료, 이상알림' : '불출, 반납완료');

        const returnMemoText = logMemo.trim()
          ? `${openIssueLogForReturn.memo ? `${openIssueLogForReturn.memo} / ` : ''}반납메모: ${logMemo.trim()}`
          : openIssueLogForReturn.memo || null;
        const returnedAt = operationAt;
        const returnedBy = currentUser?.name || '작업자';

        if (logType === '교정 반입') {
          const { error: calibrationReturnLogError } = await supabase
            .from('inventory_logs')
            .insert([{
              inventory_id: targetItem.id,
              item_code: targetItem.code || null,
              item_name: targetItem.name || targetItem.item || openIssueLogForReturn.item_name,
              type: finalLogType,
              quantity: qtyChange,
              worker_name: returnedBy,
              issued_by: openIssueLogForReturn.issued_by || openIssueLogForReturn.worker_name || '불출자 미기록',
              returned_by: returnedBy,
              memo: returnMemoText,
              batch_id: openIssueLogForReturn.batch_id || operationBatchId,
              is_new: true,
              created_at: returnedAt
            }]);
          if (calibrationReturnLogError) throw calibrationReturnLogError;
        } else {
          const { error: logUpdateError } = await supabase
            .from('inventory_logs')
            .update({
              type: finalLogType,
              quantity: qtyChange,
              worker_name: openIssueLogForReturn.worker_name || openIssueLogForReturn.issued_by || '불출자 미기록',
              issued_by: openIssueLogForReturn.issued_by || openIssueLogForReturn.worker_name || '불출자 미기록',
              returned_by: returnedBy,
              memo: returnMemoText,
              is_new: true,
              updated_at: returnedAt
            })
            .eq('id', openIssueLogForReturn.id);
          if (logUpdateError) throw logUpdateError;
        }

        if (openIssueLogForReturn.batch_id) {
          const { error: batchItemUpdateError } = await supabase
            .from('inventory_batch_items')
            .update({
              status: 'RETURNED',
              returned_by: returnedBy,
              returned_at: returnedAt
            })
            .eq('batch_id', openIssueLogForReturn.batch_id)
            .eq('inventory_id', targetItem.id)
            .eq('status', 'ISSUED');
          if (batchItemUpdateError) throw batchItemUpdateError;
        }

        // 교정 반입은 일반 기자재 반납 이력과 분리하여 inventory_logs의 교정 이력에서만 관리합니다.
        if (logType !== '교정 반입') {
          const { error: returnHistoryError } = await supabase
            .from('inventory_return_history')
            .insert([{
              inventory_id: targetItem.id,
              item_code: targetItem.type === 'CABIN' ? (targetItem.no || targetItem.code || null) : (targetItem.code || null),
              item_name: targetItem.name || targetItem.item || null,
              quantity: qtyChange,
              issued_by: openIssueLogForReturn.issued_by || openIssueLogForReturn.worker_name || '불출자 미기록',
              returned_by: returnedBy,
              issued_at: openIssueLogForReturn.created_at || null,
              returned_at: returnedAt,
              memo: returnMemoText,
              created_at: returnedAt
            }]);
          if (returnHistoryError) throw returnHistoryError;
        }
      } else {
        const { error: logError } = await supabase
          .from('inventory_logs')
          .insert([{
            inventory_id: targetItem.id,
            item_code: targetItem.type === 'CABIN' ? (targetItem.no || targetItem.code || null) : (targetItem.code || null),
            item_name: targetItem.name || targetItem.item,
            type: finalLogType,
            quantity: qtyChange,
            worker_name: currentUser?.name || '작업자',
            issued_by: currentUser?.name || '작업자',
            returned_by: null,
            memo: logMemo.trim() || null,
            batch_id: operationBatchId,
            is_new: true,
            created_at: operationAt
          }]);

        if (logError) {
          // 이력이 남지 않으면 줄인 수량을 되돌립니다.
          await supabase.from('inventory').update({ quantity: currentQty, updated_at: new Date().toISOString() }).eq('id', targetItem.id).eq('quantity', newQty);
          throw logError;
        }

        if ((logType === '불출' || logType === '교정 반출') && targetItem.type === '고정') {
          const { error: batchItemError } = await supabase
            .from('inventory_batch_items')
            .insert([{
              batch_id: operationBatchId,
              inventory_id: targetItem.id,
              inventory_type: '고정',
              item_code: targetItem.code || null,
              item_name: targetItem.name || targetItem.item || null,
              quantity: qtyChange,
              issued_by: currentUser?.name || '작업자',
              issued_at: operationAt,
              status: 'ISSUED',
              memo: logMemo.trim() || null
            }]);
          if (batchItemError) throw batchItemError;
        }
      }

      if (logType === '불출' || logType === '소모성 사용') rememberUsageMemo(logMemo);
      showCenterToast(logType === '소모성 사용' ? `${targetItem.name || targetItem.item || '자재'} ${qtyChange}${targetItem.unit || 'EA'} 사용이 등록되었습니다.` : `${logType} 처리가 완료되었습니다.`);
      setShowLogSheet(false);
      await fetchInventory();
      await fetchInventoryLogs();
    } catch (err: any) {
      showCenterToast('처리 중 오류가 발생했습니다: ' + err.message);
    } finally {
      setLogSubmitting(false);
    }
  };

  const fetchReturnHistories = useCallback(async () => {
    setLoadingReturnHistories(true);
    try {
      const { data, error } = await supabase
        .from('inventory_return_history')
        .select('id, inventory_id, item_code, item_name, quantity, issued_by, returned_by, issued_at, returned_at, memo, created_at')
        .order('returned_at', { ascending: false });
      if (error) throw error;
      setReturnHistories((data || []) as InventoryReturnHistory[]);
    } catch (err: any) {
      showCenterToast('반납 이력 조회 실패: ' + (err?.message || '알 수 없는 오류'));
    } finally {
      setLoadingReturnHistories(false);
    }
  }, []);

  const handleBatchReturnById = async (batchId: string, customMemo?: string, hasIssue: boolean = false, perItemIssueIds?: string[]) => {
    if (!batchId || batchReturnProcessingId) return;

    const cleanBatchId = String(batchId).trim();
    if (!cleanBatchId) {
      showCenterToast('반납할 일괄 불출 번호가 없습니다.');
      return;
    }

    setBatchReturnProcessingId(cleanBatchId);

    try {
      const returnedBy = currentUser?.name || '작업자';
      let selectedIssueRows: any[] = [];
      if (perItemIssueIds && perItemIssueIds.length > 0) {
        const { data: batchRows, error: batchRowsError } = await supabase
          .from('inventory_batch_items')
          .select('inventory_id, inventory_type, item_code, item_name, quantity')
          .eq('batch_id', cleanBatchId)
          .eq('status', 'ISSUED')
          .in('inventory_id', perItemIssueIds);
        if (batchRowsError) throw batchRowsError;
        selectedIssueRows = batchRows || [];
      }

      const { data, error } = await supabase.rpc('return_inventory_batch', {
        p_batch_id: cleanBatchId,
        p_returned_by: returnedBy,
        p_memo: customMemo?.trim() || null,
        // 개별 이상 체크가 지정된 경우 전체 일괄 이력에 이상 표시하지 않고 품목별 기록을 남깁니다.
        p_has_issue: perItemIssueIds ? false : hasIssue,
      });

      if (error) {
        console.error('일괄 반납 RPC 오류:', error);
        showCenterToast(`일괄 반납 처리 중 오류가 발생했습니다: ${error.message || '알 수 없는 오류'}`);
        return;
      }

      const returnedCount = Number(data?.returned_count || 0);

      if (perItemIssueIds && selectedIssueRows.length > 0) {
        const issueAt = new Date().toISOString();
        const issueLogs = selectedIssueRows.map((row: any) => ({
          inventory_id: row.inventory_id,
          item_code: row.item_code || null,
          item_name: row.item_name || '품목명 미확인',
          type: '이상알림',
          quantity: Number(row.quantity || 1),
          worker_name: returnedBy,
          issued_by: returnedBy,
          returned_by: returnedBy,
          memo: `${customMemo?.trim() ? `${customMemo.trim()} / ` : ''}반납 시 개별 이상(결함) 체크`,
          batch_id: cleanBatchId,
          is_new: true,
          created_at: issueAt,
        }));
        const { error: issueLogError } = await supabase.from('inventory_logs').insert(issueLogs);
        if (issueLogError) {
          console.error('개별 이상알림 이력 저장 실패:', issueLogError);
          showCenterToast('반납은 완료됐지만 일부 이상알림 저장에 실패했습니다. 권한/RLS 설정을 확인해주세요.');
        }
      }

      showCenterToast(
        returnedCount > 0
          ? `일괄 불출된 ${returnedCount}개 품목이 모두 반납되었습니다.`
          : '일괄 반납 처리가 완료되었습니다.'
      );

      await Promise.all([
        fetchInventory(),
        fetchInventoryLogs(),
        fetchReturnHistories(),
      ]);
    } catch (err: any) {
      console.error('일괄 반납 예외 발생:', err);
      showCenterToast(`일괄 반납 처리 중 오류가 발생했습니다: ${err?.message || '알 수 없는 오류'}`);
    } finally {
      setBatchReturnProcessingId(null);
    }
  };
  

  const handleCabinBatchIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedCabinIds.length === 0) return;

    try {
      const selectedItems = cabinInventoryList.filter(item => selectedCabinIds.includes(String(item.id)));
      if (selectedItems.length === 0) return;

      const firstItemName = selectedItems[0].name || selectedItems[0].item || 'CABIN 품목';
      const integratedItemName = selectedItems.length === 1 
        ? firstItemName 
        : `${firstItemName} 외 ${selectedItems.length - 1}건`;

      const batchId = typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `CABIN-BATCH-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const issuedAt = new Date().toISOString();
      const issuedBy = currentUser?.name || '작업자';
      const batchMemo = cabinBatchMemo.trim() || 'CABIN 교정/작업용 일괄 불출';

      const { error: batchError } = await supabase.from('inventory_batch_items').insert(
        selectedItems.map(item => ({
          batch_id: batchId,
          inventory_id: item.id,
          inventory_type: 'CABIN',
          item_code: item.no || item.code || `CBN-${item.id}`,
          item_name: item.name || item.item || 'CABIN 품목',
          quantity: 1,
          issued_by: issuedBy,
          issued_at: issuedAt,
          status: 'ISSUED',
          memo: batchMemo
        }))
      );
      if (batchError) throw batchError;

      const { error: logError } = await supabase
        .from('inventory_logs')
        .insert([{
          inventory_id: null,
          item_name: `[CABIN 일괄 불출] ${integratedItemName}`,
          type: '불출',
          quantity: selectedItems.length,
          worker_name: issuedBy,
          issued_by: issuedBy,
          memo: batchMemo,
          batch_id: batchId,
          created_at: issuedAt
        }]);

      if (logError) throw logError;

      showCenterToast(`선택된 ${selectedItems.length}개 품목이 일괄 불출되었습니다.`);
      setShowCabinBatchModal(false);
      setSelectedCabinIds([]);
      setCabinBatchMemo('');
      await fetchInventoryLogs();
    } catch (err: any) {
      showCenterToast('CABIN 일괄 불출 처리 중 오류가 발생했습니다: ' + err.message);
    }
  };

  const handleCabinBatchReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedCabinIds.length === 0) return;

    try {
      const { data: candidateRows, error: candidateError } = await supabase
        .from('inventory_batch_items')
        .select('batch_id, inventory_id, issued_at')
        .eq('inventory_type', 'CABIN')
        .eq('status', 'ISSUED')
        .in('inventory_id', selectedCabinIds)
        .order('issued_at', { ascending: false });
      if (candidateError) throw candidateError;

      const matchingBatchIds = Array.from(new Set((candidateRows || []).map((row: any) => row.batch_id).filter(Boolean)));
      let targetBatchId: string | null = null;
      for (const candidateBatchId of matchingBatchIds) {
        const { data: rows, error } = await supabase
          .from('inventory_batch_items')
          .select('inventory_id')
          .eq('batch_id', candidateBatchId)
          .eq('inventory_type', 'CABIN')
          .eq('status', 'ISSUED');
        if (error) throw error;
        const rowIds = (rows || []).map((row: any) => String(row.inventory_id));
        if (rowIds.length === selectedCabinIds.length && selectedCabinIds.every(id => rowIds.includes(String(id)))) {
          targetBatchId = candidateBatchId;
          break;
        }
      }

      if (!targetBatchId) {
        showCenterToast('선택한 CABIN 품목 중 동일한 일괄 불출 건으로 아직 반납되지 않은 품목을 찾을 수 없습니다. 최근 불출/반납 이력에서 일괄 반납을 진행해주세요.');
        return;
      }

      await handleBatchReturnById(targetBatchId, cabinBatchReturnMemo, cabinBatchReturnHasIssue, cabinBatchReturnHasIssue ? cabinBatchIssueIds : undefined);
      setShowCabinBatchReturnModal(false);
      setSelectedCabinIds([]);
      setCabinBatchReturnMemo('');
      setCabinBatchReturnHasIssue(false);
      setCabinBatchIssueIds([]);
    } catch (err: any) {
      showCenterToast('CABIN 일괄 반납 처리 중 오류가 발생했습니다: ' + (err?.message || '알 수 없는 오류'));
    }
  };

  const handleOpenReturnHistory = async () => {
    setSelectedReturnHistoryIds([]);
    setIsReturnHistoryOpen(true);
    await fetchReturnHistories();
  };

  const handleDeleteReturnHistory = async (id: string | number) => {
    if (!isAdmin) {
      showCenterToast('관리자 권한이 있는 인원만 반납 이력을 삭제할 수 있습니다.');
      return;
    }
    setPendingDeleteReturnHistoryId(id);
  };

  const executeDeleteReturnHistory = async () => {
    const id = pendingDeleteReturnHistoryId;
    if (id === null) return;
    setPendingDeleteReturnHistoryId(null);
    try {
      const { error } = await supabase
        .from('inventory_return_history')
        .delete()
        .eq('id', id);
      if (error) throw error;
      setReturnHistories(prev => prev.filter(history => String(history.id) !== String(id)));
      setSelectedReturnHistoryIds(prev => prev.filter(item => String(item) !== String(id)));
      showCenterToast('반납 이력이 삭제되었습니다.');
    } catch (err: any) {
      showCenterToast('반납 이력 삭제 실패: ' + (err?.message || '알 수 없는 오류'));
    }
  };


  const toggleSelectReturnHistory = (id: string | number) => {
    const strId = String(id);
    setSelectedReturnHistoryIds(prev =>
      prev.includes(strId) ? prev.filter(item => item !== strId) : [...prev, strId]
    );
  };

  const handleOpenBatchDeleteReturnHistories = () => {
    if (!isAdmin) return showCenterToast('관리자만 삭제할 수 있습니다.');
    if (selectedReturnHistoryIds.length === 0) return showCenterToast('삭제할 반납 이력을 선택해주세요.');
    setShowBatchDeleteReturnHistoryConfirm(true);
  };

  const executeBatchDeleteReturnHistories = async () => {
    setShowBatchDeleteReturnHistoryConfirm(false);
    try {
      const { error } = await supabase
        .from('inventory_return_history')
        .delete()
        .in('id', selectedReturnHistoryIds);
      if (error) throw error;

      showCenterToast('선택된 반납 이력이 삭제되었습니다.');
      setReturnHistories(prev => prev.filter(h => !selectedReturnHistoryIds.includes(String(h.id))));
      setSelectedReturnHistoryIds([]);
    } catch (err: any) {
      showCenterToast('반납 이력 일괄 삭제 실패: ' + err.message);
    }
  };

  const handleSubmitReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetReturnLog || returnSubmittingRef.current) return;
    returnSubmittingRef.current = true;

    try {
      const qtyToReturn = Number(returnQty);
      if (qtyToReturn <= 0) {
        showCenterToast('반납 수량은 1 이상이어야 합니다.');
        return;
      }

      // 교정 반출은 일반 일괄 불출/반납 처리와 완전히 분리합니다.
      // 교정 반출 로그에도 batch_id가 있을 수 있으므로, 교정 건은 아래 별도 처리로 보냅니다.
      const isCalibrationReturn = String(targetReturnLog.type || '').includes('교정 반출');
      if (targetReturnLog.batch_id && !isCalibrationReturn) {
        const batchId = String(targetReturnLog.batch_id).trim();
        const batchQuantity = Number(targetReturnLog.quantity || 0);

        if (!batchId) {
          showCenterToast('일괄 불출 번호를 확인할 수 없습니다.');
          return;
        }

        if (batchQuantity > 0 && qtyToReturn !== batchQuantity) {
          showCenterToast(`일괄 불출 건은 전체 수량(${batchQuantity}개)을 한 번에 반납해야 합니다.`);
          return;
        }

        await handleBatchReturnById(batchId, returnMemo, returnHasIssue, returnBatchItems.length > 0 ? (returnHasIssue ? returnIssueItemIds : []) : undefined);
        setShowReturnModal(false);
        setTargetReturnLog(null);
        setReturnBatchItems([]);
        setReturnIssueItemIds([]);
        return;
      }

      let foundItem: any | null = null;
      
      if (targetReturnLog.inventory_id) {
        const { data: invData } = await supabase.from('inventory').select('*').eq('id', targetReturnLog.inventory_id).maybeSingle();
        if (invData) {
          foundItem = invData;
        } else {
          const { data: cabinData } = await supabase.from('cabin_inventory').select('*').eq('id', targetReturnLog.inventory_id).maybeSingle();
          if (cabinData) foundItem = { ...cabinData, type: 'CABIN', quantity: 1, unit: 'EA' };
        }
      }

      if (!foundItem) {
        const matchedInventoryItem = findInventoryItemForLog(targetReturnLog);
        if (matchedInventoryItem) {
          foundItem = matchedInventoryItem;
        } else if (targetReturnLog.item_name) {
          const { data: cabinDataByName } = await supabase.from('cabin_inventory').select('*').eq('item', targetReturnLog.item_name).limit(1);
          if (cabinDataByName && cabinDataByName.length > 0) {
            foundItem = { ...cabinDataByName[0], type: 'CABIN', quantity: 1, unit: 'EA' };
          }
        }
      }

      if (!foundItem) {
        showCenterToast(`'${targetReturnLog.item_name}'에 해당하는 자재 정보를 데이터베이스에서 찾을 수 없습니다.`);
        return;
      }

      if (foundItem.type === '소모성') {
        showCenterToast('소모성 자재는 반납 처리를 할 수 없습니다.');
        return;
      }

      // 교정 반입은 교정 반출 로그와 별도의 교정 반입 로그로 기록합니다.
      // inventory_return_history에는 절대 INSERT하지 않으며 일반 반납 RPC도 호출하지 않습니다.
      if (isCalibrationReturn) {
        const returnedAt = new Date().toISOString();
        const returnedBy = currentUser?.name || '작업자';
        const quantity = Number(qtyToReturn);

        if (foundItem.type !== 'CABIN') {
          const currentQty = Number(foundItem.quantity || 0);
          const initialQty = Number(foundItem.initial_quantity);
          if (Number.isFinite(initialQty) && initialQty >= 0 && currentQty + quantity > initialQty) {
            showCenterToast(`교정 반입 후 수량이 최초 보유수량(${initialQty} ${foundItem.unit || 'EA'})을 초과할 수 없습니다.`);
            return;
          }
          const { error: inventoryUpdateError } = await supabase
            .from('inventory')
            .update({ quantity: currentQty + quantity, updated_at: returnedAt })
            .eq('id', foundItem.id);
          if (inventoryUpdateError) throw inventoryUpdateError;
        }

        const { error: calibrationInboundError } = await supabase
          .from('inventory_logs')
          .insert([{
            inventory_id: targetReturnLog.inventory_id || foundItem.id || null,
            item_code: targetReturnLog.item_code || foundItem.code || foundItem.no || null,
            item_name: targetReturnLog.item_name || foundItem.name || foundItem.item || '교정 자재',
            type: returnHasIssue ? '교정 반입, 이상알림' : '교정 반입',
            quantity,
            worker_name: returnedBy,
            issued_by: targetReturnLog.issued_by || targetReturnLog.worker_name || '불출자 미기록',
            returned_by: returnedBy,
            memo: returnMemo.trim() ? `교정 반입 메모: ${returnMemo.trim()}` : targetReturnLog.memo || null,
            batch_id: targetReturnLog.batch_id || null,
            is_new: true,
            created_at: returnedAt
          }]);
        if (calibrationInboundError) throw calibrationInboundError;

        // 원래 교정 반출 로그를 완료 상태로 표시해 재반입 버튼이 다시 나타나지 않게 합니다.
        const { error: calibrationOutboundUpdateError } = await supabase
          .from('inventory_logs')
          .update({
            type: '교정 반출, 교정 반입완료',
            returned_by: returnedBy,
            is_new: true,
            updated_at: returnedAt
          })
          .eq('id', targetReturnLog.id);
        if (calibrationOutboundUpdateError) throw calibrationOutboundUpdateError;

        if (targetReturnLog.batch_id) {
          const { error: batchItemUpdateError } = await supabase
            .from('inventory_batch_items')
            .update({ status: 'RETURNED', returned_by: returnedBy, returned_at: returnedAt })
            .eq('batch_id', String(targetReturnLog.batch_id))
            .eq('inventory_id', targetReturnLog.inventory_id)
            .eq('status', 'ISSUED');
          if (batchItemUpdateError) throw batchItemUpdateError;
        }

        showCenterToast('교정 반입이 완료되었습니다. 교정 이력에 별도로 기록했습니다.');
        setShowReturnModal(false);
        setTargetReturnLog(null);
        if (foundItem.type === 'CABIN') await fetchCabinInventory();
        else await fetchInventory();
        await fetchInventoryLogs();
        return;
      }

      if (foundItem.type !== 'CABIN') {
        const currentQty = Number(foundItem.quantity || 0);
        const initialQty = Number(foundItem.initial_quantity);

        if (Number.isFinite(initialQty) && initialQty >= 0 && currentQty + qtyToReturn > initialQty) {
          showCenterToast(`반납 후 수량이 최초 보유수량(${initialQty} ${foundItem.unit || 'EA'})을 초과할 수 없습니다.`);
          return;
        }

        const { error: invErr } = await supabase
          .from('inventory')
          .update({ quantity: currentQty + qtyToReturn, updated_at: new Date().toISOString() })
          .eq('id', foundItem.id);
        if (invErr) throw invErr;
      }

      const finalLogType = returnHasIssue ? '불출, 반납완료, 이상알림' : '불출, 반납완료';
      const memoText = returnMemo.trim() ? `반납메모: ${returnMemo.trim()}` : targetReturnLog.memo;
      const returnHistoryIssuedBy = targetReturnLog.issued_by || targetReturnLog.worker_name || '불출자 미기록';
      const returnHistoryItemCode = targetReturnLog.item_code || foundItem.code || foundItem.no || null;
      const returnHistoryIssuedAt = targetReturnLog.created_at || null;
      const returnHistoryReturnedAt = new Date().toISOString();

      const { error: logErr } = await supabase
        .from('inventory_logs')
        .update({ 
          type: finalLogType, 
          quantity: qtyToReturn, 
          returned_by: currentUser?.name || '작업자',
          memo: memoText,
          is_new: true,
          updated_at: new Date().toISOString() 
        })
        .eq('id', targetReturnLog.id);
      if (logErr) throw logErr;

      const { error: returnHistoryError } = await supabase
        .from('inventory_return_history')
        .insert([{
          inventory_id: foundItem.id ?? targetReturnLog.inventory_id ?? null,
          item_code: returnHistoryItemCode,
          item_name: targetReturnLog.item_name || foundItem.name || foundItem.item || null,
          quantity: qtyToReturn,
          issued_by: returnHistoryIssuedBy,
          returned_by: currentUser?.name || '작업자',
          issued_at: returnHistoryIssuedAt,
          returned_at: returnHistoryReturnedAt,
          memo: memoText || null,
          created_at: returnHistoryReturnedAt
        }]);
      if (returnHistoryError) throw returnHistoryError;

      showCenterToast('반납 처리가 완료되었습니다.');
      setShowReturnModal(false);
      if (foundItem.type === 'CABIN') {
        await fetchCabinInventory();
      } else {
        await fetchInventory();
      }
      await fetchInventoryLogs();
    } catch (err: any) {
      showCenterToast('반납 처리 중 오류가 발생했습니다: ' + err.message);
    } finally {
      returnSubmittingRef.current = false;
    }
  };

  const handleOpenReturnModal = async (log: InventoryLog) => {
    if (String(log.type || '').includes('교정 반출')) {
      const item = log.inventory_id ? inventoryList.find(row => String(row.id) === String(log.inventory_id)) : undefined;
      if (usesCalibrationReturn(item)) { setCalibrationReturnItem(item); return; }
    }
    setTargetReturnLog(log);
    setReturnQty(log.quantity || 1);
    setReturnHasIssue(false);
    setReturnMemo('');
    setReturnBatchItems([]);
    setReturnIssueItemIds([]);
    setShowReturnModal(true);
    if (log.batch_id) {
      try {
        const { data, error } = await supabase
          .from('inventory_batch_items')
          .select('inventory_id, inventory_type, item_code, item_name, quantity')
          .eq('batch_id', String(log.batch_id))
          .eq('status', 'ISSUED')
          .order('item_name', { ascending: true });
        if (error) throw error;
        setReturnBatchItems(data || []);
      } catch (error: any) {
        showCenterToast('불출 품목 목록 조회 실패: ' + (error?.message || '알 수 없는 오류'));
      }
    }
  };

  const handleOpenEditLog = (log: InventoryLog) => {
    if (!isAdmin) {
      showCenterToast('관리자 권한이 있는 인원만 수정할 수 있습니다.');
      return;
    }
    setTargetEditLog(log);
    setEditLogQty(log.quantity || 1);
    setEditLogMemo(log.memo || '');
    setShowEditLogModal(true);
  };

  const handleSubmitEditLog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetEditLog) return;

    try {
      const newQty = Number(editLogQty);
      if (newQty <= 0) {
        showCenterToast('수량은 1 이상이어야 합니다.');
        return;
      }

      const { error } = await supabase
        .from('inventory_logs')
        .update({ 
          quantity: newQty, 
          memo: editLogMemo.trim() || null,
          updated_at: new Date().toISOString() 
        })
        .eq('id', targetEditLog.id);

      if (error) throw error;

      showCenterToast('불출/반납 이력이 수정되었습니다.');
      setShowEditLogModal(false);
      setTargetEditLog(null);
      await fetchInventoryLogs();
    } catch (err: any) {
      showCenterToast('이력 수정 실패: ' + err.message);
    }
  };

  const handleOpenDeleteLog = (logId: string | number) => {
    if (!isAdmin) {
      showCenterToast('관리자 권한이 있는 인원만 삭제할 수 있습니다.');
      return;
    }
    setPendingDeleteLogId(logId);
  };

  const executeDeleteLog = async () => {
    const logId = pendingDeleteLogId;
    if (logId === null || logId === undefined) return;
    setPendingDeleteLogId(null);

    try {
      const { error } = await supabase
        .from('inventory_logs')
        .delete()
        .eq('id', logId);
      if (error) throw error;
      showCenterToast('이력이 삭제되었습니다.');
      await fetchInventoryLogs();
    } catch (err: any) {
      showCenterToast('이력 삭제 실패: ' + err.message);
    }
  };

  const handleOpenBatchDeleteLogs = () => {
    if (!isAdmin) return showCenterToast('관리자만 삭제할 수 있습니다.');
    if (selectedLogIds.length === 0) return showCenterToast('삭제할 이력을 선택해주세요.');
    setShowBatchDeleteConfirm(true);
  };

  const executeBatchDeleteLogs = async () => {
    setShowBatchDeleteConfirm(false);

    try {
      const { error } = await supabase
        .from('inventory_logs')
        .delete()
        .in('id', selectedLogIds);
      if (error) throw error;

      showCenterToast('선택된 이력이 삭제되었습니다.');
      setSelectedLogIds([]);
      await fetchInventoryLogs();
    } catch (err: any) {
      showCenterToast('일괄 삭제 실패: ' + err.message);
    }
  };


  const toggleSelectLog = (id: string | number) => {
    const strId = String(id);
    setSelectedLogIds(prev => 
      prev.includes(strId) ? prev.filter(item => item !== strId) : [...prev, strId]
    );
  };

  // 현재 화면의 목록과 무관하게 전체 등록 데이터를 기준으로 Excel을 생성합니다.
  // usage를 주면 소모성 시트 뒤에 사용량(주별·월별·기간)·사용내역 시트를 덧붙입니다.
  const exportInventoryExcel = async (target: '전체' | '기자재' | '소모성' | 'CABIN', usage?: UsageReport) => {
    try {
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'MP-LNG 기자재 관리';
      workbook.subject = '기자재 및 CABIN 현황';
      workbook.title = target === 'CABIN' ? 'Instrument calibration certificate' : target === '소모성' ? '소모성 현황' : '기자재 현황';

      const safeSheetName = (raw: string, used: Set<string>) => {
        let base = String(raw || '기타').replace(/[\\/*?:\[\]]/g, '_').trim() || '기타';
        base = base.slice(0, 31);
        let name = base;
        let index = 2;
        while (used.has(name.toLowerCase())) {
          const suffix = `_${index++}`;
          name = `${base.slice(0, 31 - suffix.length)}${suffix}`;
        }
        used.add(name.toLowerCase());
        return name;
      };
      const usedSheetNames = new Set<string>();
      const centerAlignment = { vertical: 'middle' as const, horizontal: 'center' as const, wrapText: true };
      const grayFill = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FFE7E9EC' } };
      const border = {
        top: { style: 'thin' as const, color: { argb: 'FFB8BEC7' } },
        bottom: { style: 'thin' as const, color: { argb: 'FFB8BEC7' } },
        left: { style: 'thin' as const, color: { argb: 'FFB8BEC7' } },
        right: { style: 'thin' as const, color: { argb: 'FFB8BEC7' } },
      };
      const setTableCellStyle = (cell: ExcelJS.Cell, bold = false, gray = false) => {
        cell.font = { name: '맑은 고딕', size: 9, bold };
        cell.alignment = centerAlignment;
        cell.border = border;
        if (gray) cell.fill = grayFill;
      };
      const autoWidth = (sheet: ExcelJS.Worksheet, minWidth = 8, maxWidth = 42) => {
        sheet.columns.forEach((column) => {
          let maxLength = 0;
          column.eachCell?.({ includeEmpty: true }, (cell) => {
            const value = cell.value == null ? '' : String(cell.value);
            maxLength = Math.max(maxLength, ...value.split('\n').map(line => line.length));
          });
          column.width = Math.min(maxWidth, Math.max(minWidth, maxLength + 3));
        });
      };

      if (target === '전체' || target === '기자재') {
        const equipment = inventoryList.filter(item => item.type === '고정');
        const categories = Array.from(new Set(equipment.map(item => String(item.category || '기타').trim() || '기타')))
          .sort((a, b) => a.localeCompare(b, 'ko-KR'));
        // 등록된 세부 카테고리가 아직 품목이 없어도 시트로 보이도록 포함합니다.
        const equipmentSheets = Array.from(new Set([...categories, ...fixedSubCategories]))
          .filter(Boolean).sort((a, b) => a.localeCompare(b, 'ko-KR'));
        for (const category of equipmentSheets) {
          const rows = equipment.filter(item => String(item.category || '기타').trim() === category);
          if (rows.length === 0 && !categories.includes(category)) continue;
          const sheet = workbook.addWorksheet(safeSheetName(category, usedSheetNames));
          const isVbtSheet = category === 'VBT';
          const columnCount = isVbtSheet ? 7 : 9;
          sheet.mergeCells(1, 1, 1, columnCount);
          const title = sheet.getCell(1, 1);
          title.value = '기자재 현황';
          title.font = { name: 'HY헤드라인M', size: 20, bold: false };
          title.alignment = centerAlignment;
          title.border = border;
          sheet.getRow(1).height = 42; // 약 56px
          const headers = isVbtSheet
            ? ['No.', '구분', '품목명', 'VBT 타입', '수량', 'S/N', '비고']
            : ['No.', '구분', '자재명', '품목명', '수량', 'S/N', '교정일', '차기교정일', '비고'];
          sheet.addRow(headers);
          sheet.getRow(2).height = 24;
          sheet.getRow(2).eachCell((cell) => { setTableCellStyle(cell, true, true); cell.font = { name: '맑은 고딕', size: 10, bold: true }; });
          const getNameCategory = (item: any) => itemSubCategoryRows.find((entry: any) =>
            entry.inventory_type === item.type &&
            entry.parent_category === item.category &&
            String(entry.material_name || '').trim() === String(item.name || item.item || '').trim() &&
            entry.is_active !== false
          )?.name || '';
          rows.sort((a, b) =>
            String(a.category || '').localeCompare(String(b.category || ''), 'ko-KR') ||
            String(getNameCategory(a)).localeCompare(String(getNameCategory(b)), 'ko-KR') ||
            String(a.name || a.item || '').localeCompare(String(b.name || b.item || ''), 'ko-KR') ||
            String(a.serial_number || a.code || '').localeCompare(String(b.serial_number || b.code || ''), 'ko-KR')
          ).forEach((item, index) => {
            const { calDate, nextCalDate } = parseCalDates(item.sub_equipment);
            const serial = item.serial_number || ((item.category === '압력계' || item.category === 'VBT') ? item.code : '') || '';
            const materialNameCategory = getNameCategory(item);
            const itemName = String(item.name || item.item || '').trim();
            const distinction = String(item.category || '').trim();
            const note = (item as any).note || (item as any).memo || (item as any).remarks || '';
            const row = isVbtSheet
              ? sheet.addRow([index + 1, distinction, itemName, String((item as any).vbt_type || '').trim(), Number(item.quantity || 0), serial, note])
              : sheet.addRow([index + 1, distinction, materialNameCategory, itemName, Number(item.quantity || 0), serial, calDate || '', nextCalDate || '', note]);
            row.height = 21;
            row.eachCell((cell, colNumber) => setTableCellStyle(cell, false, colNumber === 1));
          });
          const lastRow = Math.max(2, sheet.rowCount);
          sheet.autoFilter = { from: { row: 2, column: 1 }, to: { row: lastRow, column: columnCount } };
          autoWidth(sheet, 8, 32);
          sheet.getColumn(1).width = Math.max(8, sheet.getColumn(1).width || 8);
          sheet.views = [{ state: 'frozen', ySplit: 2 }];
        }
      }

      if (target === '전체' || target === '소모성') {
        // 소모성은 카테고리별로 시트를 나누지 않고 한 시트에 모읍니다. (카테고리 열 + 필터로 구분)
        const consumables = inventoryList
          .filter(item => item.type === '소모성')
          .map(item => ({ item, category: String(item.category || '기타').trim() || '기타' }))
          .sort((a, b) =>
            a.category.localeCompare(b.category, 'ko-KR') ||
            String(a.item.name || a.item.item || '').localeCompare(String(b.item.name || b.item.item || ''), 'ko-KR')
          );
        if (consumables.length > 0 || target === '소모성') {
          const sheet = workbook.addWorksheet(safeSheetName('소모성 현황', usedSheetNames));
          const columnCount = 8;
          sheet.mergeCells(1, 1, 1, columnCount);
          const title = sheet.getCell(1, 1);
          title.value = '소모성 현황';
          title.font = { name: 'HY헤드라인M', size: 20, bold: false };
          title.alignment = centerAlignment;
          title.border = border;
          sheet.getRow(1).height = 42;
          const headers = ['No.', '카테고리', '품목명', '입고수량', '사용수량', '폐기수량', '잔여수량', '비고'];
          sheet.addRow(headers);
          sheet.getRow(2).height = 24;
          sheet.getRow(2).eachCell((cell) => { setTableCellStyle(cell, true, true); cell.font = { name: '맑은 고딕', size: 10, bold: true }; });
          consumables.forEach(({ item, category }, index) => {
            // 입고수량 = 최초 보유수량 + 이후 입고, 사용수량 = 입고 - 폐기 - 잔여 (이력 조회 건수와 무관)
            const flow = getConsumableFlow(item);
            const note = (item as any).note || (item as any).memo || (item as any).remarks || (flow.reliable ? '' : '최초 보유수량 미등록');
            const row = sheet.addRow([index + 1, category, item.name || item.item || '', flow.reliable ? flow.totalIn : '', flow.reliable ? flow.used : '', flow.disposed, flow.remaining, note]);
            row.height = 21;
            row.eachCell((cell, colNumber) => setTableCellStyle(cell, false, colNumber === 1));
          });
          if (consumables.length === 0) {
            const empty = sheet.addRow(['등록된 소모품이 없습니다.']);
            sheet.mergeCells(empty.number, 1, empty.number, columnCount);
            setTableCellStyle(sheet.getCell(empty.number, 1));
          }
          const lastRow = Math.max(2, sheet.rowCount);
          sheet.autoFilter = { from: { row: 2, column: 1 }, to: { row: lastRow, column: columnCount } };
          autoWidth(sheet, 8, 32);
          sheet.views = [{ state: 'frozen', ySplit: 2 }];
        }
      }

      if (usage) {
        addUsageSheets(workbook, usage, (raw) => safeSheetName(raw, usedSheetNames));
      }

      if (target === '전체' || target === 'CABIN') {
        // CABIN 탭을 열기 전에도 드롭다운에서 바로 내려받을 수 있도록 필요할 때만 자료를 조회합니다.
        let cabin = cabinInventoryList.slice();
        if (cabin.length === 0) {
          const { data, error } = await supabase
            .from('cabin_inventory')
            .select('id, no, item, sheet_name, location_or_section, maker_model, serial_number, cert_no, calibration_date');
          if (error) throw error;
          cabin = (data || []).map((row: any) => ({
            ...row,
            type: 'CABIN',
            code: row.no || `CBN-${row.id}`,
            name: row.item || '제목 없음',
            category: row.sheet_name || '기타',
            quantity: 1,
            unit: 'EA',
            location: row.location_or_section || 'CABIN',
            sub_equipment: row.calibration_date ? `${row.calibration_date}` : null,
          }));
        }
        const sheets = Array.from(new Set([
          ...customCabinSheets,
          ...cabin.map(item => cleanSheetName(String(item.sheet_name || item.category || '기타'))),
        ])).filter(Boolean).sort((a, b) => a.localeCompare(b, 'ko-KR'));
        for (const category of sheets) {
          const rows = cabin.filter(item => cleanSheetName(String(item.sheet_name || item.category || '기타')) === category)
            .sort((a, b) => compareCabinIdentifier(a.no, b.no));
          if (!rows.length) continue;
          const sheet = workbook.addWorksheet(safeSheetName(category, usedSheetNames));
          sheet.mergeCells(1, 1, 1, 6);
          const title = sheet.getCell(1, 1);
          title.value = 'Instrument calibration certificate';
          title.font = { name: 'HY헤드라인M', size: 20, bold: false };
          title.alignment = centerAlignment;
          title.border = border;
          sheet.getRow(1).height = 42; // 약 56px
          const headers = ['No.', 'ITEM', 'MAKER/MODEL', 'Serial No(S/N)', '성적서 번호(Cert.No.)', '교정일(Date of Calibration)'];
          const itemNames = Array.from(new Set(rows.map(item => String(item.item || item.name || '제목 없음').trim()))).sort((a, b) => a.localeCompare(b, 'ko-KR'));
          for (const itemName of itemNames) {
            const group = rows.filter(item => String(item.item || item.name || '제목 없음').trim() === itemName)
              .sort((a, b) => compareCabinIdentifier(a.no, b.no));
            const subtitleRow = sheet.addRow([itemName]);
            sheet.mergeCells(subtitleRow.number, 1, subtitleRow.number, 6);
            subtitleRow.height = 30;
            const subtitle = sheet.getCell(subtitleRow.number, 1);
            subtitle.font = { name: '맑은 고딕', size: 16, bold: false };
            subtitle.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
            subtitle.border = border;
            const headerRow = sheet.addRow(headers);
            headerRow.height = 24;
            headerRow.eachCell((cell) => { setTableCellStyle(cell, true, true); cell.font = { name: '맑은 고딕', size: 10, bold: true }; });
            group.forEach((item, index) => {
              const row = sheet.addRow([index + 1, item.item || item.name || '', item.maker_model || '', item.serial_number || '', item.cert_no || '', item.calibration_date || '']);
              row.height = 21;
              row.eachCell((cell, colNumber) => setTableCellStyle(cell, false, colNumber === 1));
            });
          }
          // CABIN 지정 열 너비는 픽셀 값을 Excel 열 너비로 환산해 적용합니다.
          [65, 158, 150, 140, 180, 190].forEach((pixels, index) => {
            sheet.getColumn(index + 1).width = Math.max(1, (pixels - 5) / 7);
          });
          sheet.views = [{ state: 'frozen', ySplit: 2 }];
        }
      }

      if (workbook.worksheets.length === 0) {
        showCenterToast('Excel로 내려받을 등록 자료가 없습니다.');
        return;
      }
      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      const date = new Date();
      const dateText = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
      const baseName = target === 'CABIN' ? 'CABIN_Instrument_calibration_certificate' : target === '기자재' ? '기자재_현황' : target === '소모성' ? '소모성_현황' : '기자재_소모성_CABIN_현황';
      anchor.download = usage
        ? `${baseName}_사용량_${usage.start.replace(/-/g, '')}-${usage.end.replace(/-/g, '')}.xlsx`
        : `${baseName}_${dateText}.xlsx`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setShowExcelDownloadMenu(false);
      showCenterToast('Excel 파일 내려받기가 완료되었습니다.');
    } catch (error: any) {
      console.error('기자재/CABIN Excel 다운로드 실패:', error);
      showCenterToast(`Excel 내려받기 실패: ${error?.message || '알 수 없는 오류'}`);
    }
  };


  const filteredInventory = useMemo(() => {
    let result: any[] = [];

    // 검색 중에는 분류와 관계없이 현재 탭 전체에서 찾습니다.
    const keyword = searchQuery.trim().toLowerCase();
    if (keyword) {
      const source: any[] = inventoryTab === 'CABIN' ? cabinInventoryList : inventoryList.filter(i => i.type === inventoryTab);
      return source
        .filter(item => inventoryTab !== '소모성' || stockFilter === '전체' || getStockStatus(item).status === stockFilter)
        .filter(item =>
        [item.name, item.item, item.code, item.no, item.serial_number].filter(Boolean).join(' ').toLowerCase().includes(keyword));
    }

    if (inventoryTab === 'CABIN') {
      result = cabinInventoryList.filter(item => {
        const itemCleanSheet = cleanSheetName(item.sheet_name);
        const matchesSheet = itemCleanSheet === selectedCabinSheet;
        if (!matchesSheet) return false;

        if (cabinCalibrationOnly && !item.calibration_date) {
          return false;
        }

        return true;
      });
    } else if (inventoryTab === '소모성') {
      const consumables = inventoryList.filter(i => i.type === '소모성');
      result = selectedConsumableCategory === '전체 보기' || stockFilter !== '전체' ? consumables : consumables.filter(item => item.category === selectedConsumableCategory);
      if (stockFilter !== '전체') result = result.filter(item => getStockStatus(item).status === stockFilter);
    } else {
      const baseFixed = inventoryList.filter(i => i.type === '고정');

      result = baseFixed.filter(item => {
        const cat = item.category || '';
        const name = item.name || '';
        const vbtType = item.vbt_type || '';
        const { calDate, nextCalDate } = parseCalDates(item.sub_equipment);

        if (selectedFixedSubCategory === '전체 보기') return true;

        if (selectedFixedSubCategory === '교정') {
          return Boolean(calDate || nextCalDate);
        }

        if (selectedFixedSubCategory === 'VBT') {
if (cat !== 'VBT') return false;
          const fullText = `${vbtType} ${name} ${item.sub_equipment || ''}`.toUpperCase();
          const knownVbtTypes = ['1L', '1S', '2L', '2S', 'FLAT'];

          if (selectedVbtSubCategory === '기타') {
            return !knownVbtTypes.some(type => fullText.includes(type));
          }
          return fullText.includes(selectedVbtSubCategory);
        }

        return selectedFixedSubCategory === '전체 보기' ? true : cat === selectedFixedSubCategory;
      });
    }

    if (selectedItemSubCategory !== '전체 보기') {
      const selectedEntry = currentItemSubCategoryEntries.find(entry => entry.name === selectedItemSubCategory);
      if (selectedEntry) {
        const materialNames = new Set(selectedEntry.materialNames);
        result = result.filter(item => {
          const itemName = inventoryTab === 'CABIN' ? item.item : item.name;
          return materialNames.has(String(itemName || '').trim());
        });
      }
    }

    if (inventoryTab === 'CABIN') {
      result = result.slice().sort((a, b) => compareCabinIdentifier(a.no, b.no));
    }

    return result;
  }, [
    inventoryTab,
    inventoryList,
    cabinInventoryList,
    selectedConsumableCategory,
    selectedFixedSubCategory,
    selectedVbtSubCategory,
    selectedCabinSheet,
    cabinCalibrationOnly,
    selectedItemSubCategory,
    currentItemSubCategoryEntries,
    searchQuery,
    stockFilter
  ]);

  const inventoryListPageSize = 20;
  const inventoryListPageCount = Math.max(1, Math.ceil(filteredInventory.length / inventoryListPageSize));
  const paginatedInventory = filteredInventory.slice((inventoryListPage - 1) * inventoryListPageSize, inventoryListPage * inventoryListPageSize);

  useEffect(() => { setInventoryListPage(1); }, [inventoryTab, selectedFixedSubCategory, selectedConsumableCategory, selectedCabinSheet, selectedItemSubCategory, selectedVbtSubCategory, cabinCalibrationOnly, searchQuery]);
  useEffect(() => { if (inventoryListPage > inventoryListPageCount) setInventoryListPage(inventoryListPageCount); }, [inventoryListPage, inventoryListPageCount]);


  const currentActiveSubCatName = getCurrentSelectedCategory();

  const isSearching = searchQuery.trim() !== '';
  const isHome = showCategoryHome && !isSearching && !(inventoryTab === '소모성' && stockFilter !== '전체');

  const categoryTiles = inventoryTab === 'CABIN'
    ? customCabinSheets.map(name => ({
        name,
        count: cabinInventoryList.filter(item => cleanSheetName(item.sheet_name) === name).length,
      }))
    : [...(inventoryTab === '고정' ? fixedSubCategories : consumableSubCategories), '전체 보기'].map(name => {
        const items = inventoryList.filter(item => item.type === inventoryTab);
        const count = name === '전체 보기' ? items.length
          : name === '교정' && inventoryTab === '고정'
            ? items.filter(item => { const d = parseCalDates(item.sub_equipment); return Boolean(d.calDate || d.nextCalDate); }).length
            : items.filter(item => item.category === name).length;
        return { name, count };
      });

  const openCategory = (name: string) => {
    if (inventoryTab === 'CABIN') {
      handleSelectCabinSheet(name);
    } else {
      setCurrentSelectedCategory(name);
      setSelectedItemSubCategory('전체 보기');
      if (name === 'VBT') setSelectedVbtSubCategory('1L');
    }
    setShowCategoryHome(false);
  };

  const switchTab = (tab: MainTab) => {
    setInventoryTab(tab);
    setSelectedItemSubCategory('전체 보기');
    setSearchQuery('');
    setStockFilter('전체');
    setShowCategoryHome(true);
  };
  // 반납완료 건은 별도 반납 이력 화면에서 확인합니다. 화면 필터는 이미 받아온 데이터에만 적용해 추가 Supabase 호출을 만들지 않습니다.
  const recentInventoryLogs = useMemo(
    () => inventoryLogs.filter(log => !log.type.includes('반납완료')),
    [inventoryLogs]
  );
  const equipmentHistoryCategories = useMemo(() => Array.from(new Set(
    inventoryList.filter(item => item.type === '고정' && item.category).map(item => String(item.category))
  )).sort((a, b) => a.localeCompare(b, 'ko-KR')), [inventoryList]);
  const filteredRecentInventoryLogs = useMemo(() => recentInventoryLogs.filter(log => {
    const matched = findInventoryItemForLog(log);
    const name = String(log.item_name || '');
    const isConsumable = matched?.type === '소모성' || log.type.includes('소모성 사용') || name.startsWith('[소모성 사용]');
    const isCabin = name.startsWith('[CABIN') || matched?.type === 'CABIN';
    const isEquipment = matched?.type === '고정' || name.startsWith('[기자재 불출]') || log.type.includes('교정');
    const isCalibration = log.type.includes('교정') || (matched?.type === '고정' && isCalibrationItem(matched));
    if (historyTypeFilter === '기자재' && (!isEquipment || isCalibration)) return false;
    if (historyTypeFilter === '소모성' && !isConsumable) return false;
    // 상단 '교정 반입' 바로가기는 실제 교정 반입 완료 행만 표시합니다.
    // 원래 교정 반출 행은 재처리를 막기 위해 '교정 반입완료' 상태로 갱신되지만,
    // 교정 반입 이력에는 포함하지 않습니다. 반입 기록 1건만 보여줍니다.
    if (historyTypeFilter === '교정반입완료') {
      const logType = String(log.type || '');
      if (!logType.includes('교정 반입') || logType.includes('교정 반출')) return false;
    }
    // 필터 탭 '교정 반출'은 교정 반출 기록만 표시합니다.
    if (historyTypeFilter === '교정' && !log.type.includes('교정')) return false;
    if (historyTypeFilter === 'CABIN' && !isCabin) return false;
    if (historyCategoryFilter !== '전체' && historyTypeFilter === '기자재') {
      // 일괄 불출 로그는 inventory_id가 없으므로 종류 필터에서도 숨기지 않습니다.
      if (matched && String(matched.category || '기타') !== historyCategoryFilter) return false;
    }
    return true;
  }), [recentInventoryLogs, findInventoryItemForLog, historyTypeFilter, historyCategoryFilter]);
  const openReturnLogs = useMemo(
    () => recentInventoryLogs.filter(log => getLogFlags(log).canReturn),
    [recentInventoryLogs]
  );
  const groupedHistoryLogs = useMemo(() => {
    const groups: { label: string; logs: InventoryLog[] }[] = [];
    filteredRecentInventoryLogs.forEach(log => {
      const label = logDayLabel(log.created_at);
      const last = groups[groups.length - 1];
      if (last && last.label === label) last.logs.push(log); else groups.push({ label, logs: [log] });
    });
    return groups;
  }, [filteredRecentInventoryLogs]);
  const filteredReturnHistories = useMemo(() => returnHistories.filter(history => {
    // 교정 반입 기록은 별도 교정 이력에서만 보여줍니다. 과거에 반납 이력에도 잘못 저장된 건은
    // 자재 ID/코드, 수량, 기록 시각을 함께 비교해 중복 노출을 막습니다.
    const isCalibrationInbound = inventoryLogs.some(log => {
      if (!String(log.type || '').includes('교정 반입')) return false;
      if (Number(history.quantity || 0) !== Number(log.quantity || 0)) return false;
      const sameId = history.inventory_id != null && log.inventory_id != null && String(history.inventory_id) === String(log.inventory_id);
      const sameCode = Boolean(history.item_code && log.item_code && String(history.item_code) === String(log.item_code));
      if (!sameId && !sameCode) return false;
      if (history.returned_at && log.created_at) {
        const delta = Math.abs(new Date(history.returned_at).getTime() - new Date(log.created_at).getTime());
        return Number.isFinite(delta) && delta < 5 * 60 * 1000;
      }
      return sameId || sameCode;
    });
    if (isCalibrationInbound) return false;
    if (returnHistoryCategoryFilter === '전체') return true;
    const matched = allInventory.find(item =>
      (history.inventory_id != null && String(item.id) === String(history.inventory_id)) ||
      (history.item_code && String(item.code || item.no || '') === String(history.item_code))
    );
    return String(matched?.category || matched?.sheet_name || '기타') === returnHistoryCategoryFilter;
  }), [returnHistories, allInventory, inventoryLogs, returnHistoryCategoryFilter]);
  return (
    <div className="w-full max-w-full overflow-x-hidden text-[#1F2937] space-y-1.5 font-sans box-border relative pb-28">
      
      <DialogCard
        open={confirmModal.isOpen}
        kind="confirm"
        danger
        title={confirmModal.title}
        message={confirmModal.message}
        onClose={() => setConfirmModal({ isOpen: false, title: '', message: '' })}
        onConfirm={async () => { const action = confirmModal.onConfirm; setConfirmModal({ isOpen: false, title: '', message: '' }); if (action) await action(); }}
      />

      <TopNotice message={toastMessage} tone="auto" />

      {/* CABIN 일괄 불출 모달 */}
      {showCabinBatchModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="bg-white rounded-xl border border-[#E2E5E9] max-w-sm w-full p-5 shadow-2xl space-y-4 text-[#1F2937]">
            <div className="flex justify-between items-center pb-2 border-b border-[#E2E5E9]">
              <h3 className="text-sm font-bold">CABIN 품목 일괄 불출</h3>
              <button onClick={() => setShowCabinBatchModal(false)}><X className="h-4 w-4" /></button>
            </div>

            <form onSubmit={handleCabinBatchIssue} className="space-y-3 text-xs">
              <div className="bg-blue-50 p-2.5 rounded-md border border-blue-200 space-y-1">
                <span className="text-2xs text-blue-700 block font-semibold">선택된 품목 수량</span>
                <p className="font-bold text-blue-900 text-sm">총 {selectedCabinIds.length}개 품목</p>
              </div>

              <div>
                <label className="block text-[#64748B] font-semibold mb-1">불출 메모 / 목적 (통합 기록)</label>
                <input 
                  type="text" 
                  placeholder="예: 정기 교정 검사 목적 일괄 불출" 
                  value={cabinBatchMemo} 
                  onChange={e => setCabinBatchMemo(e.target.value)} 
                  className="w-full px-2.5 py-1.5 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" 
                />
              </div>

              <div className="flex space-x-2 pt-2">
                <button type="button" onClick={() => setShowCabinBatchModal(false)} className="flex-1 py-2 bg-gray-100 hover:bg-gray-200 text-[#64748B] font-semibold text-xs rounded-lg transition">취소</button>
                <button type="submit" className="flex-1 py-2 bg-[#243B5A] hover:bg-[#1d3049] text-white font-semibold text-xs rounded-lg transition">일괄 불출 확정</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CABIN 일괄 반납 모달 */}
      {showCabinBatchReturnModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="bg-white rounded-xl border border-[#E2E5E9] max-w-sm w-full p-5 shadow-2xl space-y-4 text-[#1F2937]">
            <div className="flex justify-between items-center pb-2 border-b border-[#E2E5E9]">
              <h3 className="text-sm font-bold">CABIN 품목 일괄 반납 및 점검</h3>
              <button onClick={() => setShowCabinBatchReturnModal(false)}><X className="h-4 w-4" /></button>
            </div>

            <form onSubmit={handleCabinBatchReturn} className="space-y-3 text-xs">
              <div className="bg-blue-50 p-2.5 rounded-md border border-blue-200 space-y-1">
                <span className="text-2xs text-blue-700 block font-semibold">선택된 반납 대상 품목</span>
                <p className="font-bold text-blue-900 text-sm">총 {selectedCabinIds.length}개 품목 일괄 반납</p>
              </div>

              <div className="bg-amber-50 p-2.5 rounded-md border border-amber-200 space-y-2">
                <label htmlFor="cabinBatchReturnHasIssue" className="flex items-center gap-2 text-amber-900 font-semibold cursor-pointer select-none">
                  <input type="checkbox" id="cabinBatchReturnHasIssue" checked={cabinBatchReturnHasIssue} onChange={e => { setCabinBatchReturnHasIssue(e.target.checked); if (!e.target.checked) setCabinBatchIssueIds([]); }} className="h-4 w-4 accent-amber-600 rounded" />
                  이상 유무 확인
                </label>
                {cabinBatchReturnHasIssue && (
                  <>
                    <p className="text-2xs text-amber-800">선택된 불출 품목 중 이상이 있는 자재에만 체크하세요.</p>
                    <div className="max-h-36 overflow-y-auto space-y-1.5">
                      {cabinInventoryList.filter(item => selectedCabinIds.includes(String(item.id))).map(item => {
                        const id = String(item.id);
                        const checked = cabinBatchIssueIds.includes(id);
                        return (
                          <label key={id} className="flex items-start gap-2 rounded-md border border-amber-200 bg-white p-2 cursor-pointer">
                            <input type="checkbox" checked={checked} onChange={e => setCabinBatchIssueIds(prev => e.target.checked ? Array.from(new Set([...prev, id])) : prev.filter(value => value !== id))} className="mt-0.5 h-4 w-4 accent-amber-600 rounded" />
                            <span className="min-w-0 flex-1 text-2xs text-[#1F2937]">{item.item || item.no || '품목명 미확인'} <span className="text-[#64748B]">({item.no || '-'})</span></span>
                            {checked && <span className="shrink-0 text-2xs font-bold text-amber-800">이상 있음</span>}
                          </label>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>

              <div>
                <label className="block text-[#64748B] font-semibold mb-1">일괄 반납 메모 / 특이사항</label>
                <input 
                  type="text" 
                  placeholder="예: 교정 완료 후 일괄 반납" 
                  value={cabinBatchReturnMemo} 
                  onChange={e => setCabinBatchReturnMemo(e.target.value)} 
                  className="w-full px-2.5 py-1.5 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" 
                />
              </div>

              <div className="flex space-x-2 pt-2">
                <button type="button" onClick={() => setShowCabinBatchReturnModal(false)} className="flex-1 py-2 bg-gray-100 hover:bg-gray-200 text-[#64748B] font-semibold text-xs rounded-lg transition">취소</button>
                <button type="submit" className="flex-1 py-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs rounded-lg transition">일괄 반납 확정</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 반납 모달 */}
      {showReturnModal && targetReturnLog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="bg-white rounded-xl border border-[#E2E5E9] max-w-sm w-full p-5 shadow-2xl space-y-4 text-[#1F2937]">
            <div className="flex justify-between items-center pb-2 border-b border-[#E2E5E9]">
              <h3 className="text-sm font-bold">반납 수량 확인 및 장비 점검</h3>
              <button onClick={() => setShowReturnModal(false)}><X className="h-4 w-4" /></button>
            </div>

            <form onSubmit={handleSubmitReturn} className="space-y-3 text-xs">
              <div className="bg-[#F5F6F8] p-2.5 rounded-md border border-[#E2E5E9] space-y-1">
                <span className="text-2xs text-[#64748B] block">품목명</span>
                <p className="font-bold text-[#1F2937]">{targetReturnLog.item_name}</p>
              </div>

              <div>
                <label className="block text-[#64748B] font-semibold mb-1">반납 수량 확인</label>
                <input 
                  type="number" inputMode="numeric" onFocus={e => e.target.select()} 
                  min="1" 
                  required
                  value={returnQty} 
                  onChange={e => setReturnQty(Number(e.target.value))} 
                  className="w-full px-2.5 py-1.5 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937] font-bold" 
                />
                <span className="text-2xs text-[#64748B] mt-1 block">불출된 수량과 실제 반납 수량이 일치하는지 확인해주세요.</span>
              </div>

              {targetReturnLog.batch_id && returnBatchItems.length > 0 ? (
                <div className="bg-amber-50 p-2.5 rounded-md border border-amber-200 space-y-2">
                  <label htmlFor="returnHasIssue" className="flex items-center gap-2 text-amber-900 font-semibold cursor-pointer select-none">
                    <input type="checkbox" id="returnHasIssue" checked={returnHasIssue} onChange={e => { setReturnHasIssue(e.target.checked); if (!e.target.checked) setReturnIssueItemIds([]); }} className="h-4 w-4 accent-amber-600 rounded" />
                    이상 유무 확인
                  </label>
                  {returnHasIssue && (
                    <>
                      <p className="text-2xs text-amber-800">불출된 자재 전체가 표시됩니다. 이상이 있는 자재에만 개별 체크하세요.</p>
                      <div className="max-h-40 overflow-y-auto space-y-1.5">
                        {returnBatchItems.map((row: any) => {
                          const id = String(row.inventory_id);
                          const checked = returnIssueItemIds.includes(id);
                          return (
                            <label key={id} className="flex items-start gap-2 rounded-md border border-amber-200 bg-white p-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={e => setReturnIssueItemIds(prev => e.target.checked ? Array.from(new Set([...prev, id])) : prev.filter(value => value !== id))}
                                className="mt-0.5 h-4 w-4 accent-amber-600 rounded"
                              />
                              <span className="min-w-0 flex-1 text-2xs text-[#1F2937]">{row.item_name || row.item_code || '품목명 미확인'} <span className="text-[#64748B]">({row.quantity || 1}개)</span></span>
                              {checked && <span className="shrink-0 text-2xs font-bold text-amber-800">이상 있음</span>}
                            </label>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <div className="bg-amber-50 p-2.5 rounded-md border border-amber-200 flex items-center space-x-2">
                  <input type="checkbox" id="returnHasIssue" checked={returnHasIssue} onChange={e => setReturnHasIssue(e.target.checked)} className="w-4 h-4 accent-amber-600 rounded" />
                  <label htmlFor="returnHasIssue" className="text-amber-900 font-semibold cursor-pointer select-none">장비 이상(결함) 있음 체크</label>
                </div>
              )}

              <div>
                <label className="block text-[#64748B] font-semibold mb-1">반납 메모 / 특이사항</label>
                <input 
                  type="text" 
                  placeholder="특이사항이 있으면 입력하세요" 
                  value={returnMemo} 
                  onChange={e => setReturnMemo(e.target.value)} 
                  className="w-full px-2.5 py-1.5 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" 
                />
              </div>

              <div className="flex space-x-2 pt-2">
                <button type="button" onClick={() => setShowReturnModal(false)} className="flex-1 py-2 bg-gray-100 hover:bg-gray-200 text-[#64748B] font-semibold text-xs rounded-lg transition">취소</button>
                <button type="submit" disabled={returnSubmittingRef.current} className="flex-1 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed text-white font-semibold text-xs rounded-lg transition">반납 확정</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 이력 수정 모달 */}
      {showEditLogModal && targetEditLog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="bg-white rounded-xl border border-[#E2E5E9] max-w-sm w-full p-5 shadow-2xl space-y-4 text-[#1F2937]">
            <div className="flex justify-between items-center pb-2 border-b border-[#E2E5E9]">
              <h3 className="text-sm font-bold">불출/반납 이력 수정</h3>
              <button onClick={() => setShowEditLogModal(false)}><X className="h-4 w-4" /></button>
            </div>

            <form onSubmit={handleSubmitEditLog} className="space-y-3 text-xs">
              <div className="bg-[#F5F6F8] p-2.5 rounded-md border border-[#E2E5E9] space-y-1">
                <span className="text-2xs text-[#64748B] block">품목명 / 구분</span>
                <p className="font-bold text-[#1F2937]">{targetEditLog.item_name} <span className="text-2xs font-normal text-blue-600">[{targetEditLog.type}]</span></p>
              </div>

              <div>
                <label className="block text-[#64748B] font-semibold mb-1">수량 수정</label>
                <input 
                  type="number" inputMode="numeric" onFocus={e => e.target.select()} 
                  min="1" 
                  required 
                  value={editLogQty} 
                  onChange={e => setEditLogQty(Number(e.target.value))} 
                  className="w-full px-2.5 py-1.5 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937] font-bold" 
                />
              </div>

              <div>
                <label className="block text-[#64748B] font-semibold mb-1">내용 / 메모 수정</label>
                <input 
                  type="text" 
                  placeholder="수정할 내용이나 메모를 입력하세요" 
                  value={editLogMemo} 
                  onChange={e => setEditLogMemo(e.target.value)} 
                  className="w-full px-2.5 py-1.5 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" 
                />
              </div>

              <div className="flex space-x-2 pt-2">
                <button type="button" onClick={() => setShowEditLogModal(false)} className="flex-1 py-2 bg-gray-100 hover:bg-gray-200 text-[#64748B] font-semibold text-xs rounded-lg transition">취소</button>
                <button type="submit" className="flex-1 py-2 bg-[#243B5A] hover:bg-[#1d3049] text-white font-semibold text-xs rounded-lg transition">수정 완료</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {pendingDeleteLogId !== null && (
        <TopLayer><div className="fixed inset-0 z-[2147483000] flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="bg-white rounded-xl border border-[#E2E5E9] max-w-sm w-full p-5 shadow-2xl space-y-4 text-center">
            <div className="mx-auto w-10 h-10 rounded-full bg-red-50 flex items-center justify-center text-red-600">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#1F2937] mb-1">이력 삭제 확인</h3>
              <p className="text-xs text-[#64748B]">정말 이 이력을 삭제하시겠습니까?</p>
            </div>
            <div className="flex space-x-2 pt-2">
              <button onClick={() => setPendingDeleteLogId(null)} className="flex-1 py-2 bg-gray-100 hover:bg-gray-200 text-[#64748B] font-semibold text-xs rounded-lg transition">취소</button>
              <button onClick={executeDeleteLog} className="flex-1 py-2 bg-red-600 hover:bg-red-700 text-white font-semibold text-xs rounded-lg transition">삭제하기</button>
            </div>
          </div>
        </div></TopLayer>
      )}

      {showBatchDeleteConfirm && (
        <TopLayer><div className="fixed inset-0 z-[2147483000] flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="bg-white rounded-xl border border-[#E2E5E9] max-w-sm w-full p-5 shadow-2xl space-y-4 text-center">
            <div className="mx-auto w-10 h-10 rounded-full bg-red-50 flex items-center justify-center text-red-600">
              <Trash2 className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#1F2937] mb-1">이력 일괄 삭제 확인</h3>
              <p className="text-xs text-[#64748B] break-keep">선택한 <strong className="text-[#1F2937]">{selectedLogIds.length}개</strong>의 이력을 정말 삭제하시겠습니까?</p>
            </div>
            <div className="flex space-x-2 pt-2">
              <button onClick={() => setShowBatchDeleteConfirm(false)} className="flex-1 py-2 bg-gray-100 hover:bg-gray-200 text-[#64748B] font-semibold text-xs rounded-lg transition">취소</button>
              <button onClick={executeBatchDeleteLogs} className="flex-1 py-2 bg-red-600 hover:bg-red-700 text-white font-semibold text-xs rounded-lg transition">일괄 삭제</button>
            </div>
          </div>
        </div></TopLayer>
      )}

      {isCabinSheetModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="bg-white rounded-xl border border-[#E2E5E9] max-w-sm w-full p-5 shadow-2xl space-y-4 text-[#1F2937]">
            <div className="flex justify-between items-center">
              <h3 className="text-sm font-bold">종류별 추가 / 수정 / 삭제</h3>
              <button onClick={() => setIsCabinSheetModalOpen(false)}><X className="h-4 w-4" /></button>
            </div>
            <div className="space-y-2">
              <div className="flex gap-1">
                <input 
                  type="text" 
                  placeholder="새로운 Sheet 이름" 
                  value={newSheetInput} 
                  onChange={e => setNewSheetInput(e.target.value)} 
                  className="w-full px-2.5 py-1.5 border border-[#E2E5E9] rounded text-xs" 
                />
                <button 
                  onClick={async () => {
                    if(!newSheetInput.trim()) return;
                    const cleaned = cleanSheetName(newSheetInput.trim());
                    if(!customCabinSheets.includes(cleaned)) {
                      const updated = [...customCabinSheets, cleaned];
                      try {
                        await persistSubCategories('CABIN', updated);
                        setCustomCabinSheets(updated);
                        setSelectedCabinSheet(cleaned);
                      } catch (error: any) {
                        showCenterToast('CABIN 종류 저장 실패: ' + (error?.message || '알 수 없는 오류'));
                      }
                    }
                    setNewSheetInput('');
                  }}
                  className="px-3 py-1.5 bg-[#243B5A] text-white rounded text-xs font-semibold shrink-0"
                >
                  추가
                </button>
              </div>

              <div className="max-h-40 overflow-y-auto space-y-1 pt-2 border-t border-[#E2E5E9]">
                {customCabinSheets.map((sheet, index) => (
                  <div key={sheet} className="flex items-center justify-between bg-[#F5F6F8] px-2 py-1 rounded text-xs">
                    {editingSheetIndex === index ? (
                      <input 
                        type="text" 
                        value={editSheetInputValue} 
                        onChange={e => setEditSheetInputValue(e.target.value)}
                        className="w-full px-1.5 py-0.5 border border-[#E2E5E9] rounded text-xs mr-1 bg-white"
                      />
                    ) : (
                      <span className="font-medium text-[#1F2937] truncate">{sheet}</span>
                    )}

                    <div className="flex items-center space-x-1 shrink-0 ml-1">
                      <button
                        type="button"
                        onClick={() => moveCabinSheet(index, -1)}
                        disabled={index === 0}
                        className="px-1 py-0.5 bg-white border border-[#E2E5E9] text-[#64748B] rounded text-2xs disabled:opacity-30"
                        title="위로 이동"
                      >
                        ▲
                      </button>
                      <button
                        type="button"
                        onClick={() => moveCabinSheet(index, 1)}
                        disabled={index === customCabinSheets.length - 1}
                        className="px-1 py-0.5 bg-white border border-[#E2E5E9] text-[#64748B] rounded text-2xs disabled:opacity-30"
                        title="아래로 이동"
                      >
                        ▼
                      </button>
                      {editingSheetIndex === index ? (
                        <button 
                          onClick={async () => {
                            if (!editSheetInputValue.trim()) return;
                            const cleaned = cleanSheetName(editSheetInputValue.trim());
                            const updated = [...customCabinSheets];
                            updated[index] = cleaned;
                            if (new Set(updated).size !== updated.length) {
                              showCenterToast('이미 존재하는 CABIN 종류입니다.');
                              return;
                            }
                            try {
                              await persistSubCategories('CABIN', updated);
                              setCustomCabinSheets(updated);
                              if (selectedCabinSheet === sheet) setSelectedCabinSheet(cleaned);
                              setEditingSheetIndex(null);
                            } catch (error: any) {
                              showCenterToast('CABIN 종류 수정 실패: ' + (error?.message || '알 수 없는 오류'));
                            }
                          }}
                          className="px-1.5 py-0.5 bg-blue-600 text-white rounded text-2xs"
                        >
                          저장
                        </button>
                      ) : (
                        <button 
                          onClick={() => {
                            setEditingSheetIndex(index);
                            setEditSheetInputValue(sheet);
                          }}
                          className="px-1.5 py-0.5 bg-gray-200 text-gray-700 rounded text-2xs"
                        >
                          수정
                        </button>
                      )}

                      <button 
                        onClick={() => {
                          showConfirm('CABIN 종류 삭제', `'${sheet}' Sheet를 삭제하시겠습니까?`, async () => {
                            const updated = customCabinSheets.filter(s => s !== sheet);
                            try {
                              await persistSubCategories('CABIN', updated);
                              setCustomCabinSheets(updated);
                              if (selectedCabinSheet === sheet && updated.length > 0) setSelectedCabinSheet(updated[0]);
                            } catch (error: any) {
                              showCenterToast('CABIN 종류 삭제 실패: ' + (error?.message || '알 수 없는 오류'));
                            }
                          });
                        }}
                        className="px-1.5 py-0.5 bg-red-100 text-red-600 rounded text-2xs"
                      >
                        삭제
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {isItemSubCatModalOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="bg-white rounded-xl border border-[#E2E5E9] max-w-lg w-full p-5 shadow-2xl space-y-4 text-[#1F2937] max-h-[85vh] overflow-y-auto">
            <div className="flex justify-between items-center">
              <h3 className="text-sm font-bold">{inventoryTab === 'CABIN' ? '자재명 추가 / 수정 / 삭제' : `${getCurrentItemSubCategoryContext().parentCategory} 종류 관리`}</h3>
              <button aria-label="닫기" onClick={() => { setIsItemSubCatModalOpen(false); setEditingItemSubCatId(null); if (kindOpenedFromCategory) { setKindOpenedFromCategory(false); setIsSubCatModalOpen(true); } }}><X className="h-4 w-4" /></button>
            </div>
            <p className="text-2xs text-[#64748B]">{inventoryTab === 'CABIN' ? 'CABIN 자재명 탭을 추가하거나 이름 및 연결 자재를 수정할 수 있습니다. 삭제해도 실제 CABIN 자재 데이터는 삭제되지 않습니다.' : '실제 자재명은 변경하지 않고, 선택한 자재들을 하나의 종류로 묶어 보여줍니다.'}</p>

            <div className="border border-[#E2E5E9] rounded-lg p-3 space-y-2 bg-[#F8FAFC]">
              <div className="flex gap-1">
                <input type="text" placeholder="예: 몽키 스패너" value={newItemSubCatName} onChange={e=>setNewItemSubCatName(e.target.value)} className="flex-1 px-2.5 py-1.5 border border-[#E2E5E9] rounded text-xs bg-white" />
                <button type="button" onClick={handleAddItemSubCategory} className="px-3 py-1.5 bg-[#243B5A] text-white rounded text-xs font-semibold">추가</button>
              </div>
              <div className="text-2xs text-[#64748B]">연결할 실제 자재명 선택 (선택하지 않으면 종류만 먼저 만들 수 있습니다)</div>
              <div className="max-h-36 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1">
                {currentMaterialNames.map(name => (
                  <label key={name} className="flex items-center gap-1.5 text-2xs bg-white border border-[#E2E5E9] rounded px-2 py-1">
                    <input type="checkbox" checked={newItemSubCatMaterialNames.includes(name)} onChange={e=>setNewItemSubCatMaterialNames(prev=>e.target.checked ? [...prev,name] : prev.filter(v=>v!==name))} />
                    <span className="truncate" title={name}>{name}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="space-y-1.5 pt-2 border-t border-[#E2E5E9]">
              {currentItemSubCategoryEntries.map(entry => (
                <div key={entry.name} className="bg-[#F5F6F8] rounded p-2">
                  {editingItemSubCatId === entry.id ? (
                    <div className="space-y-2">
                      <input type="text" value={editingItemSubCatName} onChange={e=>setEditingItemSubCatName(e.target.value)} className="w-full px-2 py-1 border border-[#E2E5E9] rounded text-xs bg-white" />
                      <div className="max-h-28 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1">
                        {currentMaterialNames.map(name => (
                          <label key={name} className="flex items-center gap-1.5 text-2xs bg-white border border-[#E2E5E9] rounded px-2 py-1">
                            <input type="checkbox" checked={editingItemSubCatMaterialNames.includes(name)} onChange={e=>setEditingItemSubCatMaterialNames(prev=>e.target.checked ? [...prev,name] : prev.filter(v=>v!==name))} />
                            <span className="truncate" title={name}>{name}</span>
                          </label>
                        ))}
                      </div>
                      <div className="flex gap-1 justify-end">
                        <button type="button" onClick={handleSaveItemSubCategoryEdit} className="px-2 py-1 bg-blue-600 text-white rounded text-2xs">저장</button>
                        <button type="button" onClick={()=>setEditingItemSubCatId(null)} className="px-2 py-1 bg-gray-200 text-[#64748B] rounded text-2xs">취소</button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-xs truncate">{entry.name}</div>
                        <div className="text-2xs text-[#64748B] truncate">{entry.materialNames.length ? `${entry.materialNames.length}개 자재 연결` : '연결된 자재 없음'}</div>
                      </div>
                      <div className="flex gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => moveCurrentItemSubCategory(currentItemSubCategoryEntries.findIndex(item => item.name === entry.name), -1)}
                          disabled={currentItemSubCategoryEntries.findIndex(item => item.name === entry.name) === 0}
                          className="px-1 py-0.5 bg-white border border-[#E2E5E9] text-[#64748B] rounded text-2xs disabled:opacity-30"
                          title="위로 이동"
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          onClick={() => moveCurrentItemSubCategory(currentItemSubCategoryEntries.findIndex(item => item.name === entry.name), 1)}
                          disabled={currentItemSubCategoryEntries.findIndex(item => item.name === entry.name) === currentItemSubCategoryEntries.length - 1}
                          className="px-1 py-0.5 bg-white border border-[#E2E5E9] text-[#64748B] rounded text-2xs disabled:opacity-30"
                          title="아래로 이동"
                        >
                          ▼
                        </button>
                        <button type="button" onClick={()=>{ setEditingItemSubCatId(entry.id); setEditingItemSubCatName(entry.name); setEditingItemSubCatMaterialNames([...entry.materialNames]); }} className="px-1.5 py-0.5 bg-gray-200 text-gray-700 rounded text-2xs">수정</button>
                        <button type="button" onClick={()=>handleDeleteItemSubCategory(entry.name)} className="px-1.5 py-0.5 bg-red-100 text-red-600 rounded text-2xs">삭제</button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
              {currentItemSubCategoryEntries.length === 0 && <div className="text-2xs text-[#94A3B8] text-center py-3">등록된 자재 종류가 없습니다.</div>}
            </div>
          </div>
        </div>
      )}

      {isSubCatModalOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="bg-white rounded-xl border border-[#E2E5E9] max-w-sm w-full p-5 shadow-2xl space-y-4 text-[#1F2937]">
            <div className="flex justify-between items-center">
              <h3 className="text-sm font-bold">{inventoryTab === '고정' ? '기자재' : inventoryTab} 분류 관리</h3>
              <button onClick={() => setIsSubCatModalOpen(false)}><X className="h-4 w-4" /></button>
            </div>
            <div className="space-y-2">
              <div className="flex gap-1">
                <input 
                  type="text" 
                  placeholder="새로운 카테고리 이름" 
                  value={newSubCatInput} 
                  onChange={e => setNewSubCatInput(e.target.value)} 
                  className="w-full px-2.5 py-1.5 border border-[#E2E5E9] rounded text-xs" 
                />
                <button 
                  onClick={async () => {
                    const name = newSubCatInput.trim();
                    if (!name) return;
                    const list = getCurrentSubCategories();
                    if (name === '전체 보기') { showCenterToast('전체 보기는 기본 항목이라 추가할 수 없습니다.'); return; }
                    if (list.includes(name)) { showCenterToast('이미 존재하는 카테고리입니다.'); setNewSubCatInput(''); return; }
                    const updated = [...list, name];
                    try {
                      if (inventoryTab === '고정' || inventoryTab === '소모성') {
                        await persistSubCategories(inventoryTab, updated);
                      }
                      setCurrentSubCategories(updated);
                      setCurrentSelectedCategory(name);
                      setNewSubCatInput('');
                    } catch (error: any) {
                      showCenterToast('서브 카테고리 저장 실패: ' + (error?.message || '알 수 없는 오류'));
                    }
                  }}
                  className="px-3 py-1.5 bg-[#243B5A] text-white rounded text-xs font-semibold shrink-0"
                >
                  추가
                </button>
              </div>

              <div className="max-h-40 overflow-y-auto space-y-1 pt-2 border-t border-[#E2E5E9]">
                {getCurrentSubCategories().map((cat, index) => (
                  <div key={cat} className="flex items-center justify-between bg-[#F5F6F8] px-2 py-1 rounded text-xs">
                    {editingSubCatIndex === index ? (
                      <input 
                        type="text" 
                        value={editSubCatInputValue} 
                        onChange={e => setEditSubCatInputValue(e.target.value)}
                        className="w-full px-1.5 py-0.5 border border-[#E2E5E9] rounded text-xs mr-1 bg-white"
                      />
                    ) : (
                      <span className="font-medium text-[#1F2937] truncate">{cat}</span>
                    )}

                    <div className="flex items-center space-x-1 shrink-0 ml-1">
                      {cat !== '교정' && cat !== 'VBT' && (
                        <button
                          type="button"
                          onClick={() => {
                            setCurrentSelectedCategory(cat);
                            setIsSubCatModalOpen(false);
                            setKindOpenedFromCategory(true);
                            void handleOpenItemSubCategorySettings();
                          }}
                          className="px-1.5 py-0.5 bg-[#EEF4FB] border border-[#BFD3EA] text-[#243B5A] font-semibold rounded text-2xs"
                        >
                          종류
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => moveCurrentSubCategory(index, -1)}
                        disabled={index === 0}
                        className="px-1 py-0.5 bg-white border border-[#E2E5E9] text-[#64748B] rounded text-2xs disabled:opacity-30"
                        title="위로 이동"
                      >
                        ▲
                      </button>
                      <button
                        type="button"
                        onClick={() => moveCurrentSubCategory(index, 1)}
                        disabled={index === getCurrentSubCategories().length - 1}
                        className="px-1 py-0.5 bg-white border border-[#E2E5E9] text-[#64748B] rounded text-2xs disabled:opacity-30"
                        title="아래로 이동"
                      >
                        ▼
                      </button>
                      {editingSubCatIndex === index ? (
                        <button 
                          onClick={async () => {
                            const newName = editSubCatInputValue.trim();
                            if (!newName) return;
                            const list = [...getCurrentSubCategories()];
                            if (list.some((value, i) => i !== index && value === newName)) {
                              showCenterToast('이미 존재하는 서브 카테고리입니다.');
                              return;
                            }
                            list[index] = newName;
                            try {
                              if (inventoryTab === '고정' || inventoryTab === '소모성') {
                                const { error: renameItemsError } = await supabase.from('inventory').update({ category: newName }).eq('type', inventoryTab).eq('category', cat);
                                if (renameItemsError) throw renameItemsError;
                                // 종류 연결도 새 카테고리 이름을 따라갑니다.
                                if (itemSubCategoryRows.some(row => row.inventory_type === inventoryTab && row.parent_category === cat)) {
                                  const { error: renameKindsError } = await supabase.from('inventory_item_subcategories').update({ parent_category: newName }).eq('inventory_type', inventoryTab).eq('parent_category', cat);
                                  if (renameKindsError) throw renameKindsError;
                                  await refreshItemSubCategoryRows();
                                }
                                void fetchInventory();
                                await persistSubCategories(inventoryTab, list);
                              }
                              setCurrentSubCategories(list);
                              if (itemCategory === cat) setItemCategory(newName);
                              if (getCurrentSelectedCategory() === cat) setCurrentSelectedCategory(newName);
                              setEditingSubCatIndex(null);
                            } catch (error: any) {
                              showCenterToast('서브 카테고리 수정 실패: ' + (error?.message || '알 수 없는 오류'));
                            }
                          }}
                          className="px-1.5 py-0.5 bg-blue-600 text-white rounded text-2xs"
                        >
                          저장
                        </button>
                      ) : (
                        <button 
                          onClick={() => {
                            setEditingSubCatIndex(index);
                            setEditSubCatInputValue(cat);
                          }}
                          className="px-1.5 py-0.5 bg-gray-200 text-gray-700 rounded text-2xs"
                        >
                          수정
                        </button>
                      )}

                      <button 
                        onClick={() => {
                          showConfirm('서브 카테고리 삭제', `'${cat}' 카테고리를 삭제하시겠습니까?`, async () => {
                            const linkedItems = inventoryList.filter(item => item.type === inventoryTab && item.category === cat);
                            if (linkedItems.length > 0) {
                              showCenterToast(`'${cat}'에 등록된 자재 ${linkedItems.length}개가 있습니다. 자재의 서브 카테고리를 먼저 변경해주세요.`);
                              return;
                            }
                            const list = getCurrentSubCategories().filter(c => c !== cat);
                            try {
                              if (inventoryTab === '고정' || inventoryTab === '소모성') {
                                await persistSubCategories(inventoryTab, list);
                              }
                              setCurrentSubCategories(list);
                              if (itemCategory === cat) setItemCategory(list[0] || '');
                              if (getCurrentSelectedCategory() === cat && list.length > 0) setCurrentSelectedCategory(list[0]);
                              else if (getCurrentSelectedCategory() === cat) setCurrentSelectedCategory('');
                            } catch (error: any) {
                              showCenterToast('서브 카테고리 삭제 실패: ' + (error?.message || '알 수 없는 오류'));
                            }
                          });
                        }}
                        className="px-1.5 py-0.5 bg-red-100 text-red-600 rounded text-2xs"
                      >
                        삭제
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="space-y-1.5">
        <div className="grid grid-cols-3 gap-1 rounded-2xl bg-[#E9ECF1] p-1">
          {([['고정', '기자재'], ['소모성', '소모품'], ['CABIN', 'CABIN']] as [MainTab, string][]).map(([value, label]) => (
            <button key={value} type="button" aria-pressed={inventoryTab === value} onClick={() => switchTab(value)}
              className={`min-h-10 rounded-xl text-sm font-bold ${inventoryTab === value ? 'bg-[#243B5A] text-white' : 'text-[#374151]'}`}>
              {label}
            </button>
          ))}
        </div>
        <input type="search" value={searchQuery} onChange={e => { setSearchQuery(e.target.value); setSelectedItemSubCategory('전체 보기'); }}
          aria-label="품명 또는 번호 검색" placeholder="품명·번호·S/N으로 바로 찾기"
          className="h-11 w-full rounded-xl border border-[#CBD5E1] bg-white px-4 text-base" />
        {inventoryTab === '소모성' && (() => {
          const consumables = inventoryList.filter(item => item.type === '소모성');
          const counts: Record<StockStatus, number> = { 정상: 0, 주의: 0, 부족: 0 };
          consumables.forEach(item => { counts[getStockStatus(item).status] += 1; });
          const bands: { key: '전체' | StockStatus; label: string; count: number; active: string; dot: string }[] = [
            { key: '전체', label: '전체', count: consumables.length, active: 'bg-[#243B5A] text-white', dot: 'bg-slate-400' },
            { key: '정상', label: '정상', count: counts.정상, active: 'bg-emerald-600 text-white', dot: 'bg-emerald-500' },
            { key: '주의', label: '주의', count: counts.주의, active: 'bg-amber-500 text-white', dot: 'bg-amber-500' },
            { key: '부족', label: '부족', count: counts.부족, active: 'bg-red-600 text-white', dot: 'bg-red-500' },
          ];
          return (
            <div>
              <div className="grid grid-cols-4 gap-1 rounded-2xl bg-[#E9ECF1] p-1" role="group" aria-label="재고 상태 필터">
                {bands.map(band => (
                  <button
                    key={band.key}
                    type="button"
                    aria-pressed={stockFilter === band.key}
                    onClick={() => { setStockFilter(band.key); setSelectedItemSubCategory('전체 보기'); }}
                    className={`flex min-h-12 flex-col items-center justify-center rounded-xl text-xs font-bold leading-tight ${stockFilter === band.key ? band.active : 'text-[#374151]'}`}
                  >
                    <span className="flex items-center gap-1">
                      {stockFilter !== band.key && <span className={`inline-block h-2 w-2 rounded-full ${band.dot}`} />}
                      {band.label}
                    </span>
                    <span className="text-sm">{band.count}</span>
                  </button>
                ))}
              </div>
              <p className="mt-1 px-1 text-2xs text-[#94A3B8]">부족: 최소 보유수량 이하 · 주의: 최소 보유수량의 {CAUTION_RATIO}배 이하 · 기준 미설정 자재는 정상으로 분류</p>
            </div>
          );
        })()}
      </div>

      {calibrationAlertItems.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg overflow-hidden shadow-2xs">
          <button
            onClick={() => setIsAlertBannerOpen(!isAlertBannerOpen)}
            className="w-full px-3 py-2 flex items-center justify-between text-amber-900 font-semibold text-xs bg-amber-100/60 hover:bg-amber-100 transition text-left"
          >
            <div className="flex items-center space-x-2 min-w-0 pr-2">
              <Bell className="h-4 w-4 text-amber-600 shrink-0" />
              <span className="truncate">교정 예정 장비 <strong className="text-amber-800 font-bold">{calibrationAlertItems.length}건</strong> 점검 필요 (30일 이내)</span>
            </div>
            {isAlertBannerOpen ? <ChevronUp className="h-4 w-4 text-amber-600 shrink-0" /> : <ChevronDown className="h-4 w-4 text-amber-600 shrink-0" />}
          </button>

          {isAlertBannerOpen && (
            <div className="p-2.5 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 text-xs border-t border-amber-200/60 bg-white">
              {calibrationAlertItems.map(({ item, daysLeft, nextCalDate }, idx) => (
                <div 
                  key={item.id || idx} 
                  className="p-2 bg-[#F5F6F8] rounded-md border border-[#E2E5E9] flex justify-between items-center min-w-0"
                >
                  <div className="min-w-0 pr-2 flex-1">
                    <div className="flex items-center space-x-1 mb-0.5 min-w-0">
                      <span className="bg-amber-100 text-amber-800 text-2xs font-mono font-bold px-1 py-0.2 rounded shrink-0">{item.code || item.no}</span>
                      <span className="font-semibold text-[#1F2937] truncate text-xs">{item.name || item.item}</span>
                    </div>
                    <span className="text-2xs text-[#64748B] block truncate">만료 예정: {nextCalDate}</span>
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <span className={`text-2xs font-bold px-2 py-0.5 rounded-full text-white ${daysLeft < 0 ? 'bg-rose-600' : 'bg-amber-500'}`}>
                      {daysLeft < 0 ? `${-daysLeft}일 지남` : daysLeft === 0 ? 'D-DAY' : `D-${daysLeft}`}
                    </span>
                    {item.type !== 'CABIN' && (
                      <button
                        type="button"
                        onClick={(event) => { event.stopPropagation(); handleOpenLogModal(item, '교정 반출'); }}
                        className="px-2 py-1 rounded border border-blue-300 bg-blue-50 text-blue-700 hover:bg-blue-100 text-2xs font-semibold whitespace-nowrap"
                      >
                        교정 반출
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {isHome && (
        <>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-4">
            {categoryTiles.map(tile => (
              <button key={tile.name} type="button" onClick={() => openCategory(tile.name)}
                className="flex min-h-[64px] flex-col justify-between rounded-xl border border-[#E2E5E9] bg-white px-3 py-2 text-left hover:border-[#243B5A]">
                <span className="break-words text-base font-bold">{tile.name === '교정' ? '교정 대상' : tile.name}</span>
                <span className="text-[13px] text-[#56616F]">{loadingCabin && inventoryTab === 'CABIN' ? '불러오는 중' : `${tile.count}건`}</span>
              </button>
            ))}
          </div>
          {isAdmin && (
            <button type="button" onClick={() => inventoryTab === 'CABIN' ? setIsCabinSheetModalOpen(true) : setIsSubCatModalOpen(true)}
              className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-[#E2E5E9] bg-white text-xs font-semibold text-[#64748B]">
              <Settings className="h-4 w-4" /> 분류 관리 (이름 · 순서 · 삭제)
            </button>
          )}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
        {isAdmin && (
          // 소모품 사용량: Excel 메뉴 안에 숨기지 않고 바로 보이게 (모바일은 Excel 위, 데스크탑은 Excel 왼쪽)
          <button
            type="button"
            onClick={() => setShowUsageReport(true)}
            className="w-full sm:w-auto flex items-center justify-center gap-1.5 rounded-full border border-[#BFD3EA] bg-[#EEF4FB] px-3.5 py-2 sm:py-1.5 text-xs font-semibold text-[#243B5A] shadow-2xs hover:bg-[#E2ECF8] transition"
          >
            <BarChart3 className="h-3.5 w-3.5 shrink-0" />
            <span>소모품 사용량</span>
            <span className="rounded-full bg-[#243B5A] px-1.5 py-0.5 text-2xs font-bold leading-none text-white">주별·월별</span>
          </button>
        )}
        <div className="relative w-full sm:w-auto">
          <button
            type="button"
            onClick={() => setShowExcelDownloadMenu(prev => !prev)}
            className="w-full sm:w-auto flex items-center justify-center gap-2 rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 sm:py-1.5 text-xs font-semibold text-[#243B5A] shadow-2xs hover:bg-[#F5F6F8] transition"
          >
            <span>Excel 내려받기</span>
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showExcelDownloadMenu ? 'rotate-180' : ''}`} />
          </button>
          {showExcelDownloadMenu && (
            <>
              <button aria-label="메뉴 닫기" className="fixed inset-0 z-30 cursor-default" onClick={() => setShowExcelDownloadMenu(false)} />
              <div className="absolute right-0 top-full mt-1 z-40 w-full sm:w-48 rounded-lg border border-[#D7DDE5] bg-white p-1.5 shadow-lg">
                <button type="button" onClick={() => void exportInventoryExcel('전체')} className="w-full rounded-md px-3 py-2.5 text-left text-xs font-medium text-[#243B5A] hover:bg-[#F1F4F8] transition">전체 내려받기</button>
                <button type="button" onClick={() => void exportInventoryExcel('기자재')} className="w-full rounded-md px-3 py-2.5 text-left text-xs font-medium text-[#243B5A] hover:bg-[#F1F4F8] transition">기자재 내려받기</button>
                <button type="button" onClick={() => void exportInventoryExcel('소모성')} className="w-full rounded-md px-3 py-2.5 text-left text-xs font-medium text-[#243B5A] hover:bg-[#F1F4F8] transition">소모성 내려받기</button>
                <button type="button" onClick={() => void exportInventoryExcel('CABIN')} className="w-full rounded-md px-3 py-2.5 text-left text-xs font-medium text-[#243B5A] hover:bg-[#F1F4F8] transition">CABIN 내려받기</button>
              </div>
            </>
          )}
        </div>

        {isAdmin && (
          <button
            onClick={() => handleOpenInventoryCreate()}
            className="w-full sm:w-auto flex items-center justify-center space-x-1 bg-[#243B5A] hover:bg-[#1d3049] text-white px-3 py-2 sm:py-1.5 rounded-lg transition font-medium text-xs shadow-2xs shrink-0"
          >
            <Plus className="h-4 w-4 shrink-0" />
            <span>신규 자재 등록</span>
          </button>
        )}
          </div>
        </>
      )}

      {!isHome && !isSearching && (
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => { setShowCategoryHome(true); setStockFilter('전체'); }}
            className="min-h-11 min-w-0 truncate rounded-xl bg-[#E9ECF1] px-4 text-sm font-bold text-[#243B5A]">
            ← {inventoryTab === 'CABIN' ? selectedCabinSheet : currentActiveSubCatName === '교정' ? '교정 대상' : currentActiveSubCatName}
          </button>
          {inventoryTab === 'CABIN' && (
            <button type="button" aria-pressed={cabinCalibrationOnly}
              onClick={() => { setCabinCalibrationOnly(!cabinCalibrationOnly); setSelectedItemSubCategory('전체 보기'); }}
              className={`ml-auto min-h-11 shrink-0 rounded-xl border px-3 text-xs font-semibold ${cabinCalibrationOnly ? 'border-amber-600 bg-amber-600 text-white' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
              교정 대상만
            </button>
          )}
          {isAdmin && (
            <button type="button" onClick={() => handleOpenInventoryCreate(inventoryTab === 'CABIN' ? selectedCabinSheet : currentActiveSubCatName)}
              className={`${inventoryTab === 'CABIN' ? '' : 'ml-auto '}flex min-h-11 shrink-0 items-center gap-1 rounded-xl bg-[#243B5A] px-3.5 text-xs font-bold text-white`}>
              <Plus className="h-4 w-4" /> 등록
            </button>
          )}
        </div>
      )}

      {!isHome && !isSearching && inventoryTab === 'CABIN' && (
        <div className="bg-white px-2.5 py-2 rounded-lg border border-[#E2E5E9] shadow-2xs flex items-center justify-between gap-2 overflow-hidden">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#64748B] shrink-0">
            <Package className="h-3.5 w-3.5 text-[#243B5A]" />
            <span>자재명:</span>
          </div>
          <div className="flex-1 min-w-0">
            <Select value={selectedItemSubCategory || '전체 보기'} onValueChange={setSelectedItemSubCategory}>
              <SelectTrigger aria-label="자재명 선택" className="h-9 w-full min-w-0 border-[#E2E5E9] bg-white text-xs font-medium text-[#1F2937] shadow-sm focus:ring-[#243B5A]/10">
                <SelectValue placeholder="자재명 선택" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="전체 보기">전체 보기</SelectItem>
                {currentItemSubCategoryOptions.map(name => <SelectItem key={name} value={name}>{name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {isAdmin && (
            <button
              onClick={handleOpenItemSubCategorySettings}
              className="p-1.5 bg-[#F5F6F8] text-[#64748B] hover:text-[#1F2937] hover:bg-[#E2E5E9] rounded-md border border-[#E2E5E9] shrink-0 transition"
              title="CABIN 자재명 추가/수정/삭제"
            >
              <Settings className="h-4 w-4 shrink-0" />
            </button>
          )}
        </div>
      )}

      {!isHome && !isSearching && inventoryTab === '고정' && selectedFixedSubCategory === 'VBT' && (
        <div className="bg-white p-1.5 rounded-lg border border-[#E2E5E9] flex overflow-x-auto gap-1 shadow-2xs">
          {(['1L', '1S', '2L', '2S', 'FLAT', '기타'] as VbtSubCategory[]).map((subCat) => (
            <button
              key={subCat}
              onClick={() => { setSelectedVbtSubCategory(subCat); setSelectedItemSubCategory('전체 보기'); }}
              className={`flex-1 min-w-[42px] py-1 rounded-md text-2xs font-semibold transition shrink-0 ${
                selectedVbtSubCategory === subCat ? 'bg-slate-700 text-white shadow-2xs' : 'bg-[#F5F6F8] text-[#64748B]'
              }`}
            >
              {subCat}
            </button>
          ))}
        </div>
      )}

      {!isHome && !isSearching && inventoryTab !== 'CABIN' && !(inventoryTab === '고정' && selectedFixedSubCategory === 'VBT') && (
        <div className="bg-white px-2.5 py-2 rounded-lg border border-[#E2E5E9] shadow-2xs flex items-center justify-between gap-2 overflow-hidden">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#64748B] shrink-0">
            <Package className="h-3.5 w-3.5 text-[#243B5A]" />
            <span>자재명:</span>
          </div>
          <div className="flex-1 min-w-0">
            <Select value={selectedItemSubCategory || '전체 보기'} onValueChange={setSelectedItemSubCategory}>
              <SelectTrigger aria-label="CABIN 자재명 선택" className="h-9 w-full min-w-0 border-[#E2E5E9] bg-white text-xs font-medium text-[#1F2937] shadow-sm focus:ring-[#243B5A]/10">
                <SelectValue placeholder="자재명 선택" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="전체 보기">전체 보기</SelectItem>
                {currentItemSubCategoryOptions.map(name => <SelectItem key={name} value={name}>{name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {isAdmin && (
            <button
              onClick={() => { setNewItemSubCatName(''); setNewItemSubCatMaterialNames([]); setEditingItemSubCatId(null); setIsItemSubCatModalOpen(true); }}
              className="p-1.5 bg-[#F5F6F8] text-[#64748B] hover:text-[#1F2937] hover:bg-[#E2E5E9] rounded-md border border-[#E2E5E9] shrink-0 transition"
              title="자재명 카테고리 수정/삭제"
            >
              <Settings className="h-4 w-4 shrink-0" />
            </button>
          )}
        </div>
      )}

      {!isHome && (<>
      <div className="flex items-center justify-between gap-2 px-1">
        <span className="text-xs font-bold text-[#64748B]">{isSearching ? '검색 결과' : '목록'} {filteredInventory.length}건</span>

        {/* [보류] CABIN 일괄 불출/반납용 전체 선택 (아날로그 처리로 숨김)
        {inventoryTab === 'CABIN' && filteredInventory.length > 0 && (
          <button
            type="button"
            onClick={toggleSelectAllCabin}
            className="px-2.5 py-1 bg-white border border-[#E2E5E9] hover:bg-[#F5F6F8] text-[#243B5A] rounded text-2xs font-semibold transition shrink-0"
          >
            {(selectedCabinIds.length === filteredInventory.length) ? '전체 선택 해제' : '전체 선택'}
          </button>
        )}
        */}


      </div>

      {/* 전체 목록 표시 구역 */}
      <div>
          <div className="space-y-2">
        {inventoryTab !== 'CABIN' && filteredInventory.length > 0 && (() => {
          const totalQuantity = filteredInventory.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
          const quantityGroups = new Map<string, number>();
          filteredInventory.forEach((item: any) => {
            const categoryName = String(item.category || '기타').trim();
            const subtype = String(item.vbt_type || '').trim();
            const groupName = subtype ? `${categoryName} · ${subtype}` : categoryName;
            quantityGroups.set(groupName, (quantityGroups.get(groupName) || 0) + (Number(item.quantity) || 0));
          });
          return (
            <details className="rounded-lg border border-blue-100 bg-blue-50/60 p-2.5">
              <summary className="flex cursor-pointer flex-wrap items-center gap-2">
                <span className="text-2xs font-bold text-[#243B5A]">현재 목록 총 수량</span>
                <span className="text-xs font-bold text-[#243B5A]">{totalQuantity.toLocaleString()} EA</span>
              </summary>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {Array.from(quantityGroups.entries()).map(([name, quantity]) => (
                  <span key={name} className="inline-flex items-center gap-1 rounded-md border border-[#E2E5E9] bg-white px-2 py-1 text-2xs text-[#475569]">
                    <span>{name}</span><strong className="text-[#1F2937]">{quantity.toLocaleString()}</strong>
                  </span>
                ))}
              </div>
            </details>
          );
        })()}
        {paginatedInventory.map((item) => {
          const isCabin = inventoryTab === 'CABIN';
          const isFixed = inventoryTab === '고정';
          const isSelected = isCabin
            ? selectedCabinIds.includes(String(item.id))
            : isFixed
              ? selectedFixedIds.includes(String(item.id))
              : selectedConsumableIds.includes(String(item.id));

          return (
            <div 
              key={item.id} 
              className={`bg-white rounded-lg border p-3 shadow-2xs hover:border-[#243B5A] transition flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 ${
                isSelected ? 'border-blue-500 bg-blue-50/20' : 'border-[#E2E5E9]'
              }`}
            >
              <div className="flex items-start space-x-2.5 min-w-0 flex-1">
                {/* [보류] CABIN 일괄 불출/반납 선택 체크박스 (아날로그 처리로 숨김)
                {isCabin && (
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => toggleSelectCabinItem(item.id)}
                    className="mt-1 h-4 w-4 rounded accent-[#243B5A] cursor-pointer shrink-0"
                  />
                )}
                */}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center space-x-2 flex-wrap gap-y-1">
                    <span className="text-2xs font-mono font-bold bg-[#F5F6F8] text-[#243B5A] border border-[#E2E5E9] px-1.5 py-0.5 rounded shrink-0">
                      {isCabin ? (item.no || 'NO-CODE') : item.code}
                    </span>
                    <h3 className="font-bold text-xs sm:text-sm text-[#1F2937] truncate">
                      {isCabin ? item.item : item.name}
                    </h3>
                    {item.vbt_type && (
                      <span className="text-2xs bg-slate-100 text-slate-700 border border-slate-200 px-1.5 py-0.2 rounded shrink-0 font-medium">
                        {item.vbt_type}
                      </span>
                    )}
                  </div>

                  <div className="text-2xs text-[#64748B] flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5">
                    {isCabin ? (
                      <>
                        {item.maker_model && <span>제조사/모델: <strong className="text-[#1F2937] font-semibold">{item.maker_model}</strong></span>}
                        {item.serial_number && <span>S/N: <strong className="text-[#1F2937] font-semibold">{item.serial_number}</strong></span>}
                        {item.cert_no && <span>성적서번호: <strong className="text-[#1F2937] font-semibold">{item.cert_no}</strong></span>}
                        {item.calibration_date && <span className="text-amber-700 bg-amber-50 px-1.5 py-0.2 rounded border border-amber-200">교정일: <strong>{item.calibration_date}</strong></span>}
                        {item.location_or_section && <span>구역/위치: <strong className="text-[#1F2937] font-semibold">{item.location_or_section}</strong></span>}
                      </>
                    ) : (
                      <>
                        {(item.serial_number || item.category === '압력계' || item.category === 'VBT') && <span>S/N: <strong className="text-[#1F2937] font-semibold">{item.serial_number || item.code || '미등록'}</strong></span>}
                        {item.location && <span>보관장소: <strong className="text-[#1F2937] font-semibold">{item.location}</strong></span>}
                        {item.sub_equipment && (
                          <span className="text-amber-700 bg-amber-50 px-1.5 py-0.2 rounded border border-amber-200">
                            교정일자: <strong>{parseCalDates(item.sub_equipment).calDate || '미등록'}</strong>{parseCalDates(item.sub_equipment).nextCalDate && ` · 차기 ${parseCalDates(item.sub_equipment).nextCalDate}`}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex sm:flex-col items-center sm:items-end justify-between w-full sm:w-auto pt-2 sm:pt-0 border-t sm:border-t-0 border-[#E2E5E9] shrink-0 gap-2">
                {!isCabin && (() => {
                  const isConsumableItem = item.type === '소모성';
                  const flow = isConsumableItem ? getConsumableFlow(item) : null;
                  const stock = isConsumableItem ? getStockStatus(item) : null;
                  const minQty = Number(item.min_quantity || 0);
                  const initialQty = Number(item.initial_quantity);
                  const hasInitial = item.initial_quantity !== null && item.initial_quantity !== undefined && Number.isFinite(initialQty);
                  const chip = 'rounded bg-slate-100 px-1.5 py-0.5 text-slate-700';
                  return (
                    <div className="text-right">
                      <span className="text-2xs text-[#64748B] block">보유</span>
                      <span className={`font-bold text-sm ${stock?.status === '부족' ? 'text-red-600' : stock?.status === '주의' ? 'text-amber-600' : 'text-[#1F2937]'}`}>
                        {item.quantity} <span className="text-xs font-normal text-[#64748B]">{item.unit}</span>
                      </span>
                      {stock && stock.status !== '정상' && (
                        <span className={`ml-1.5 rounded px-1.5 py-0.5 text-2xs font-bold ${stock.status === '부족' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-800'}`}>{stock.status}</span>
                      )}
                      {flow && (
                        <div className="mt-1 flex flex-wrap justify-end gap-1 text-2xs">
                          {flow.reliable ? (
                            <>
                              <span className={chip}>입고 {flow.totalIn}</span>
                              <span className={chip}>사용 {flow.used}</span>
                              {flow.disposed > 0 && <span className={chip}>폐기 {flow.disposed}</span>}
                            </>
                          ) : (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-500">최초 수량 미등록</span>
                          )}
                          <span className={chip}>기준 {minQty > 0 ? minQty : '미설정'}</span>
                        </div>
                      )}
                      {!flow && hasInitial && (
                        <div className="mt-1 flex flex-wrap justify-end gap-1 text-2xs">
                          <span className={chip}>전체 {initialQty}</span>
                          {/* [보류] 불출중 표시 (아날로그 처리)
                          {initialQty > Number(item.quantity || 0) && <span className="rounded bg-blue-50 px-1.5 py-0.5 text-blue-700">불출중 {initialQty - Number(item.quantity || 0)}</span>}
                          */}
                        </div>
                      )}
                    </div>
                  );
                })()}

                <div className="flex flex-wrap items-center justify-end gap-1.5 max-w-full">
                  {isAdmin && !isCabin && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleOpenInboundModal(item)}
                        className="px-2.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded text-xs font-semibold transition border border-emerald-200 flex items-center space-x-1"
                        title="보유수량에 입고 수량을 추가합니다"
                      >
                        <ArrowDownRight className="h-3 w-3" />
                        <span>입고</span>
                      </button>
                      {item.type === '소모성' && (
                        <button
                          type="button"
                          onClick={() => Number(item.quantity || 0) < 1 ? showCenterToast('보유수량이 없어 사용할 수 없습니다.') : handleOpenLogModal(item, '소모성 사용')}
                          className="px-2.5 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 rounded text-xs font-semibold transition border border-amber-200 flex items-center space-x-1"
                          title="사용한 수량을 보유수량에서 뺍니다"
                        >
                          <ArrowUpRight className="h-3 w-3" />
                          <span>사용</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleOpenDisposeModal(item)}
                        className="px-2.5 py-1.5 bg-red-50 hover:bg-red-100 text-red-700 rounded text-xs font-semibold transition border border-red-200 flex items-center space-x-1"
                        title="파손·노후 등으로 폐기합니다"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>폐기</span>
                      </button>
                      {item.type === '소모성' ? (
                        <button
                          type="button"
                          onClick={() => { setMinQtyItem(item); setMinQtyInput(Number(item.min_quantity || 0)); }}
                          className="px-2.5 py-1.5 bg-white hover:bg-[#F5F6F8] text-[#475569] rounded text-xs font-semibold transition border border-[#E2E5E9] flex items-center space-x-1"
                          title="최소 보유수량(부족 기준) 설정"
                        >
                          <Settings className="h-3 w-3" />
                          <span>기준</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleOpenInventoryEdit(item)}
                          className="px-2.5 py-1.5 bg-white hover:bg-[#F5F6F8] text-[#475569] rounded text-xs font-semibold transition border border-[#E2E5E9] flex items-center space-x-1"
                          title="수정"
                        >
                          <Pencil className="h-3 w-3" />
                          <span>수정</span>
                        </button>
                      )}
                    </>
                  )}
                  {!isCabin && item.type !== '소모성' && isCalibrationItem(item) && (
                    <Select value="" onValueChange={(value) => handleOpenLogModal(item, value as '교정 반출' | '교정 반입')}>
                      <SelectTrigger aria-label="교정 작업 선택" className="h-8 w-[76px] sm:w-[92px] max-w-full border-blue-200 bg-blue-50 px-1.5 sm:px-2 text-2xs sm:text-xs font-semibold text-blue-700 shadow-none focus:ring-0">
                        <SelectValue placeholder="교정 ▾" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="교정 반출">교정 반출</SelectItem>
                        <SelectItem value="교정 반입">교정 반입</SelectItem>
                      </SelectContent>
                    </Select>
                  )}

                  {isCabin && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleOpenLogModal(item, '교정 반출')}
                        className="px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 rounded text-xs font-semibold transition border border-blue-200 flex items-center space-x-1"
                      >
                        <ArrowUpRight className="h-3 w-3" />
                        <span>교정 반출</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleOpenLogModal(item, '교정 반입')}
                        className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded text-xs font-semibold transition border border-blue-700 flex items-center space-x-1"
                      >
                        <ArrowDownRight className="h-3 w-3" />
                        <span>교정 반입</span>
                      </button>
                    </>
                  )}

                  {isAdmin && isCabin && (
                    <button
                      onClick={() => handleOpenInventoryEdit(item)}
                      className="p-1 text-[#64748B] hover:text-[#1F2937] hover:bg-[#F5F6F8] rounded transition"
                      title="수정"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {filteredInventory.length > inventoryListPageSize && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E5E9] px-2 py-3">
            <span className="text-2xs text-[#64748B]">총 {filteredInventory.length}개 중 {((inventoryListPage - 1) * inventoryListPageSize) + 1}–{Math.min(inventoryListPage * inventoryListPageSize, filteredInventory.length)}개</span>
            <div className="flex items-center gap-1">
              <button type="button" disabled={inventoryListPage <= 1} onClick={() => setInventoryListPage(1)} className="rounded-md border border-[#E2E5E9] px-2.5 py-1.5 text-xs font-semibold text-[#243B5A] disabled:opacity-40">처음</button>
              <button type="button" disabled={inventoryListPage <= 1} onClick={() => setInventoryListPage(page => Math.max(1, page - 1))} className="rounded-md border border-[#E2E5E9] px-2.5 py-1.5 text-xs font-semibold text-[#243B5A] disabled:opacity-40">이전</button>
              <span className="min-w-[54px] text-center text-xs font-bold text-[#243B5A]">{inventoryListPage} / {inventoryListPageCount}</span>
              <button type="button" disabled={inventoryListPage >= inventoryListPageCount} onClick={() => setInventoryListPage(page => Math.min(inventoryListPageCount, page + 1))} className="rounded-md border border-[#E2E5E9] px-2.5 py-1.5 text-xs font-semibold text-[#243B5A] disabled:opacity-40">다음</button>
              <button type="button" disabled={inventoryListPage >= inventoryListPageCount} onClick={() => setInventoryListPage(inventoryListPageCount)} className="rounded-md border border-[#E2E5E9] px-2.5 py-1.5 text-xs font-semibold text-[#243B5A] disabled:opacity-40">끝</button>
            </div>
          </div>
        )}

        {filteredInventory.length === 0 && (
          <div className="bg-white rounded-lg border border-[#E2E5E9] p-8 text-center text-[#64748B] text-xs">
            등록되었거나 선택 조건에 해당하는 자재가 존재하지 않습니다.
          </div>
        )}
          </div>
      </div>
      </>)}

      {/* 이력 섹션: 미반납 현황(기본) / 전체 기록 */}
      <div className="bg-white rounded-lg border border-[#E2E5E9] overflow-hidden shadow-2xs mt-4">
        <div className="px-3.5 py-2.5 bg-[#F5F6F8] border-b border-[#E2E5E9] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <History className="h-4 w-4 shrink-0 text-[#243B5A]" />
            <h2 className="text-xs font-bold text-[#1F2937]">자재 이력</h2>
          </div>
          <button
            onClick={() => setIsHistorySectionOpen(!isHistorySectionOpen)}
            className="text-[#64748B] hover:text-[#1F2937] p-1"
            aria-label={isHistorySectionOpen ? '이력 접기' : '이력 펼치기'}
          >
            {isHistorySectionOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
        </div>

        {isHistorySectionOpen && (
          <div className="p-3 space-y-3">
            {/* [보류] 불출/반납을 아날로그로 처리하므로 '미반납 현황' 전환을 숨김 (필요 시 주석 해제)
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#F1F4F8] p-1">
              <button type="button" onClick={() => { setHistoryView('OPEN'); setLogSelectMode(false); setSelectedLogIds([]); }} className={`rounded-md py-2 text-xs font-bold transition ${historyView === 'OPEN' ? 'bg-[#243B5A] text-white shadow-2xs' : 'text-[#64748B]'}`}>
                미반납 현황{openReturnLogs.length > 0 ? ` ${openReturnLogs.length}` : ''}
              </button>
              <button type="button" onClick={() => setHistoryView('ALL')} className={`rounded-md py-2 text-xs font-bold transition ${historyView === 'ALL' ? 'bg-[#243B5A] text-white shadow-2xs' : 'text-[#64748B]'}`}>
                전체 기록
              </button>
            </div>
            */}

            {historyView === 'ALL' && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {([['전체', '전체'], ['기자재', '기자재'], ['소모성', '소모성'], ['교정', '교정'], ['CABIN', 'CABIN']] as const).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => { setHistoryTypeFilter(value); setHistoryCategoryFilter('전체'); setSelectedLogIds([]); }}
                      className={`rounded-full border px-3 py-1.5 text-2xs font-semibold transition ${historyTypeFilter === value ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#E2E5E9] bg-white text-[#64748B]'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {historyTypeFilter === '기자재' && equipmentHistoryCategories.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {['전체', ...equipmentHistoryCategories].map(category => (
                      <button
                        key={category}
                        type="button"
                        onClick={() => { setHistoryCategoryFilter(category); setSelectedLogIds([]); }}
                        className={`rounded-md border px-2 py-1 text-2xs font-semibold ${historyCategoryFilter === category ? 'border-[#243B5A] bg-[#E8EEF6] text-[#243B5A]' : 'border-[#E2E5E9] bg-white text-[#64748B]'}`}
                      >
                        {category === '전체' ? '전체 종류' : category}
                      </button>
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-[#64748B]">
                  <span>최근 {filteredRecentInventoryLogs.length}건 · 반납 완료 건은 아래 반납 이력에서 확인</span>
                  <div className="flex items-center gap-1.5">
                    <button type="button" onClick={handleOpenReturnHistory} className="rounded-md border border-[#E2E5E9] bg-white px-2 py-1 font-semibold text-[#243B5A]">기자재 반납 이력</button>
                    {isAdmin && (
                      <button type="button" onClick={() => { setLogSelectMode(prev => !prev); setSelectedLogIds([]); }} className={`rounded-md border px-2 py-1 font-semibold ${logSelectMode ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#E2E5E9] bg-white text-[#243B5A]'}`}>
                        {logSelectMode ? '선택 끝내기' : '선택'}
                      </button>
                    )}
                  </div>
                </div>
                {isAdmin && logSelectMode && (
                  <div className="flex items-center justify-between rounded-lg bg-[#F5F6F8] px-3 py-2 text-2xs font-semibold text-[#64748B]">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={filteredRecentInventoryLogs.length > 0 && filteredRecentInventoryLogs.every(log => selectedLogIds.includes(String(log.id)))}
                        onChange={() => { const visibleIds = filteredRecentInventoryLogs.map(log => String(log.id)); const allVisibleSelected = visibleIds.length > 0 && visibleIds.every(id => selectedLogIds.includes(id)); setSelectedLogIds(prev => allVisibleSelected ? prev.filter(id => !visibleIds.includes(id)) : Array.from(new Set([...prev, ...visibleIds]))); }}
                        className="h-3.5 w-3.5 rounded accent-[#243B5A]"
                      />
                      전체 선택
                    </label>
                    {selectedLogIds.length > 0 && (
                      <button onClick={handleOpenBatchDeleteLogs} className="flex items-center gap-1 rounded-md bg-red-600 px-2.5 py-1 text-2xs font-bold text-white">
                        <Trash2 className="h-3 w-3" /> 선택 삭제 ({selectedLogIds.length})
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {(() => {
              const renderLog = (log: InventoryLog) => {
                const flags = getLogFlags(log);
                const isSelected = selectedLogIds.includes(String(log.id));
                const isExpanded = expandedLogId === log.id;
                const isIssueAlert = flags.type.includes('이상알림');
                const matchedHistoryItem = findInventoryItemForLog(log);
                const serialNo = matchedHistoryItem?.serial_number;
                const issuedBy = log.issued_by || log.worker_name;
                const isCalibrationLog = flags.type.includes('교정');
                const badgeClass = flags.type.includes('폐기') ? 'bg-red-100 text-red-800' : isCalibrationLog ? 'bg-blue-100 text-blue-800' : flags.completed ? 'bg-emerald-100 text-emerald-800' : flags.consumableUsage ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-700';
                const cleanName = String(log.item_name || '').replace(/^\[[^\]]*\]\s*/, '') || log.item_name;
                return (
                  <div key={log.id} className={`rounded-lg border transition ${isSelected ? 'border-blue-300 bg-blue-50/40' : 'border-[#E2E5E9] bg-white'}`}>
                    <div className="flex items-center gap-2 p-2.5">
                      {isAdmin && logSelectMode && historyView === 'ALL' && (
                        <input type="checkbox" checked={isSelected} onChange={() => toggleSelectLog(log.id)} className="h-4 w-4 shrink-0 rounded accent-[#243B5A]" />
                      )}
                      <button type="button" onClick={() => setExpandedLogId(isExpanded ? null : log.id)} className="min-w-0 flex-1 text-left">
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          {log.is_new && <span className="text-xs font-extrabold leading-none text-red-600" title="신규/변경 이력">N</span>}
                          <span className={`shrink-0 rounded px-1.5 py-0.5 text-2xs font-bold ${badgeClass}`}>{log.type}</span>
                          <span className="min-w-0 break-words text-xs font-bold text-[#1F2937]">{cleanName}</span>
                          <span className="shrink-0 text-2xs text-[#64748B]">{log.quantity}EA</span>
                          {isIssueAlert && <span className="shrink-0 rounded border border-red-200 bg-red-100 px-1.5 py-0.5 text-2xs font-bold text-red-700">이상 발생</span>}
                        </div>
                        <div className="mt-0.5 text-2xs text-[#64748B]">
                          {issuedBy || '-'}{log.returned_by ? ` → ${log.returned_by}` : ''} · {formatLogTime(log.created_at)}
                        </div>
                      </button>
                      {flags.canReturn && flags.type.includes('교정 반출') ? (
                        <button
                          type="button"
                          disabled={batchReturnProcessingId === log.batch_id && Boolean(log.batch_id)}
                          onClick={() => handleOpenReturnModal(log)}
                          className={`shrink-0 rounded-lg px-3 py-2 text-2xs font-bold text-white disabled:bg-gray-300 ${flags.type.includes('교정 반출') ? 'bg-blue-600' : 'bg-emerald-600'}`}
                        >
                          {batchReturnProcessingId === log.batch_id && Boolean(log.batch_id) ? '처리중...' : flags.type.includes('교정 반출') ? '교정 반입' : flags.isBatch ? '일괄 반납' : '반납'}
                        </button>
                      ) : null}
                    </div>
                    {isExpanded && (
                      <div className="space-y-1.5 border-t border-[#E2E5E9] bg-[#F8FAFC] px-3 py-2 text-2xs text-[#475569]">
                        <div>{new Date(log.created_at).toLocaleString('ko-KR')}</div>
                        {serialNo && <div>시리얼번호: <span className="font-mono">{serialNo}</span></div>}
                        {log.memo ? <div className="whitespace-pre-wrap break-words">메모: {log.memo}</div> : <div className="text-[#94A3B8]">메모 없음</div>}
                        {isAdmin && (
                          <div className="flex gap-2 pt-1">
                            <button onClick={() => handleOpenEditLog(log)} className="flex items-center gap-1 rounded-md border border-[#E2E5E9] bg-white px-2.5 py-1.5 font-semibold text-[#243B5A]"><Pencil className="h-3 w-3" /> 수정</button>
                            <button onClick={() => handleOpenDeleteLog(log.id)} className="flex items-center gap-1 rounded-md border border-red-200 bg-white px-2.5 py-1.5 font-semibold text-red-600"><Trash2 className="h-3 w-3" /> 삭제</button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              };

              if (historyView === 'OPEN') {
                return openReturnLogs.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-[#E2E5E9] py-8 text-center text-xs text-[#64748B]">
                    반납할 불출 건이 없습니다.
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-96 overflow-y-auto pr-0.5">{openReturnLogs.map(renderLog)}</div>
                );
              }
              return groupedHistoryLogs.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[#E2E5E9] py-8 text-center text-xs text-[#64748B]">
                  조건에 맞는 이력이 없습니다.
                </div>
              ) : (
                <div className="space-y-3 max-h-[28rem] overflow-y-auto pr-0.5">
                  {groupedHistoryLogs.map(group => (
                    <div key={group.label} className="space-y-1.5">
                      <div className="sticky top-0 z-10 bg-white/95 py-0.5 text-2xs font-bold text-[#64748B]">{group.label}</div>
                      {group.logs.map(renderLog)}
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
        )}
      </div>

      {pendingDeleteReturnHistoryId !== null && (
        <TopLayer><div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="bg-white rounded-xl border border-[#E2E5E9] max-w-sm w-full p-5 shadow-2xl space-y-4 text-center">
            <div className="mx-auto w-10 h-10 rounded-full bg-red-50 flex items-center justify-center text-red-600">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#1F2937] mb-1">반납 이력 삭제 확인</h3>
              <p className="text-xs text-[#64748B]">정말 이 반납 이력을 삭제하시겠습니까?</p>
            </div>
            <div className="flex space-x-2 pt-2">
              <button onClick={() => setPendingDeleteReturnHistoryId(null)} className="flex-1 py-2 bg-gray-100 hover:bg-gray-200 text-[#64748B] font-semibold text-xs rounded-lg transition">취소</button>
              <button onClick={executeDeleteReturnHistory} className="flex-1 py-2 bg-red-600 hover:bg-red-700 text-white font-semibold text-xs rounded-lg transition">삭제하기</button>
            </div>
          </div>
        </div></TopLayer>
      )}

      {showBatchDeleteReturnHistoryConfirm && (
        <TopLayer><div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="bg-white rounded-xl border border-[#E2E5E9] max-w-sm w-full p-5 shadow-2xl space-y-4 text-center">
            <div className="mx-auto w-10 h-10 rounded-full bg-red-50 flex items-center justify-center text-red-600">
              <Trash2 className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#1F2937] mb-1">반납 이력 일괄 삭제 확인</h3>
              <p className="text-xs text-[#64748B] break-keep">선택한 <strong className="text-[#1F2937]">{selectedReturnHistoryIds.length}개</strong>의 반납 이력을 정말 삭제하시겠습니까?</p>
            </div>
            <div className="flex space-x-2 pt-2">
              <button onClick={() => setShowBatchDeleteReturnHistoryConfirm(false)} className="flex-1 py-2 bg-gray-100 hover:bg-gray-200 text-[#64748B] font-semibold text-xs rounded-lg transition">취소</button>
              <button onClick={executeBatchDeleteReturnHistories} className="flex-1 py-2 bg-red-600 hover:bg-red-700 text-white font-semibold text-xs rounded-lg transition">일괄 삭제</button>
            </div>
          </div>
        </div></TopLayer>
      )}

      {isReturnHistoryOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="bg-white rounded-xl border border-[#E2E5E9] max-w-5xl w-full p-5 shadow-2xl space-y-4 text-[#1F2937] max-h-[90vh] overflow-hidden flex flex-col">
            <div className="flex justify-between items-center pb-2 border-b border-[#E2E5E9] shrink-0">
              <div className="flex items-center space-x-2">
                <History className="h-4 w-4 text-[#243B5A]" />
                <h3 className="text-sm font-bold">기자재 반납 이력</h3>
                <span className="text-2xs bg-emerald-100 text-emerald-800 px-1.5 py-0.2 rounded font-semibold">{filteredReturnHistories.length}건</span>
              </div>
              <div className="flex items-center space-x-2">
                {isAdmin && selectedReturnHistoryIds.length > 0 && (
                  <button
                    type="button"
                    onClick={handleOpenBatchDeleteReturnHistories}
                    className="px-2.5 py-1 bg-red-600 hover:bg-red-700 text-white rounded text-xs font-semibold transition flex items-center space-x-1 shadow-2xs"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>선택 삭제 ({selectedReturnHistoryIds.length})</span>
                  </button>
                )}
                <button type="button" onClick={() => setIsReturnHistoryOpen(false)} className="text-[#64748B] hover:text-[#1F2937] p-1"><X className="h-4 w-4" /></button>
              </div>
            </div>

            {isAdmin && filteredReturnHistories.length > 0 && (
              <div className="flex items-center justify-between bg-[#F5F6F8] px-3 py-1.5 rounded-md border border-[#E2E5E9] text-xs shrink-0">
                <label className="flex items-center space-x-2 font-semibold text-[#64748B] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={filteredReturnHistories.length > 0 && filteredReturnHistories.every(history => selectedReturnHistoryIds.includes(String(history.id)))}
                    onChange={() => { const visibleIds = filteredReturnHistories.map(history => String(history.id)); const allVisibleSelected = visibleIds.length > 0 && visibleIds.every(id => selectedReturnHistoryIds.includes(id)); setSelectedReturnHistoryIds(prev => allVisibleSelected ? prev.filter(id => !visibleIds.includes(id)) : Array.from(new Set([...prev, ...visibleIds]))); }}
                    className="h-3.5 w-3.5 rounded accent-[#243B5A] cursor-pointer"
                  />
                  <span>전체 선택 ({filteredReturnHistories.filter(history => selectedReturnHistoryIds.includes(String(history.id))).length}/{filteredReturnHistories.length})</span>
                </label>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <label htmlFor="return-history-category" className="text-2xs font-semibold text-[#64748B]">기자재 종류</label>
              <Select value={returnHistoryCategoryFilter} onValueChange={value => { setReturnHistoryCategoryFilter(value); setSelectedReturnHistoryIds([]); }}>
                <SelectTrigger id="return-history-category" className="h-8 min-w-0 max-w-full border-[#E2E5E9] bg-white text-xs text-[#1F2937]">
                  <SelectValue placeholder="전체 종류" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="전체">전체 종류</SelectItem>
                  {Array.from(new Set(inventoryList.filter(item => item.type === '고정' && (item.category || item.sheet_name)).map(item => String(item.category || item.sheet_name)))).sort((a, b) => a.localeCompare(b, 'ko-KR')).map(category => <SelectItem key={category} value={category}>{category}</SelectItem>)}
                </SelectContent>
              </Select>
              {returnHistoryCategoryFilter !== '전체' && <button type="button" onClick={() => { setReturnHistoryCategoryFilter('전체'); setSelectedReturnHistoryIds([]); }} className="text-2xs text-[#64748B] underline">필터 초기화</button>}
            </div>

            <div className="overflow-y-auto max-h-[65vh] space-y-1.5 flex-1 pr-1">
              {loadingReturnHistories ? (
                <div className="text-center py-8 text-[#64748B] text-xs">반납 이력을 불러오는 중입니다.</div>
              ) : filteredReturnHistories.length === 0 ? (
                <div className="text-center py-8 text-[#64748B] text-xs">등록된 기자재 반납 이력이 없습니다. 교정 반입 내역은 상단의 교정 반입에서 확인하세요.</div>
              ) : (
                filteredReturnHistories.map((history) => {
                  const isSelected = selectedReturnHistoryIds.includes(String(history.id));
                  return (
                    <div 
                      key={history.id} 
                      className={`p-2.5 rounded-lg border text-xs flex flex-col lg:flex-row justify-between gap-2 transition ${
                        isSelected ? 'bg-blue-50/40 border-blue-300' : 'bg-[#F5F6F8]/50 border-[#E2E5E9]'
                      }`}
                    >
                      <div className="flex items-start space-x-2 min-w-0 flex-1">
                        {isAdmin && (
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelectReturnHistory(history.id)}
                            className="mt-0.5 h-3.5 w-3.5 rounded accent-[#243B5A] cursor-pointer shrink-0"
                          />
                        )}
                        <div className="min-w-0 space-y-1 flex-1">
                          <div className="flex items-center flex-wrap gap-1.5">
                            <span className="px-1.5 py-0.2 rounded text-2xs font-bold bg-emerald-100 text-emerald-800">반납완료</span>
                            <span className="font-bold text-[#1F2937] truncate">{history.item_name || '-'}</span>
                            <span className="text-2xs font-mono bg-white border border-[#E2E5E9] text-[#475569] px-1.5 py-0.2 rounded">시리얼번호: {allInventory.find(item => item.type === '고정' && (item.code === history.item_code || item.name === history.item_name))?.serial_number || '-'}</span>
                            <span className="text-2xs text-[#64748B]">({history.quantity} EA)</span>
                          </div>
                          <div className="text-2xs text-[#64748B] flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span>불출자: <strong className="text-[#1F2937]">{history.issued_by || '-'}</strong></span><span>|</span>
                            <span>반납자: <strong className="text-[#1F2937]">{history.returned_by || '-'}</strong></span><span>|</span>
                            <span>불출일시: {history.issued_at ? new Date(history.issued_at).toLocaleString('ko-KR') : '-'}</span><span>|</span>
                            <span>반납일시: {history.returned_at ? new Date(history.returned_at).toLocaleString('ko-KR') : '-'}</span>
                            {history.memo && <><span>|</span><span className="text-slate-600 truncate max-w-xs">메모: {history.memo}</span></>}
                          </div>
                        </div>
                      </div>

                      {isAdmin && (
                        <button type="button" onClick={() => handleDeleteReturnHistory(history.id)} className="p-1 text-red-500 hover:text-red-700 hover:bg-red-50 rounded transition self-end lg:self-center shrink-0" title="반납 이력 삭제">
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* 폐기 모달 */}
      {disposeItem && (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-slate-900/40 backdrop-blur-xs sm:p-4" onClick={() => !disposeSubmitting && setDisposeItem(null)}>
          <div className="flex max-h-[92vh] w-full max-w-sm flex-col rounded-t-2xl sm:rounded-xl border border-[#E2E5E9] bg-white shadow-2xl text-[#1F2937]" onClick={event => event.stopPropagation()}>
            <div className="flex items-start justify-between border-b border-[#E2E5E9] px-4 py-3">
              <div className="min-w-0">
                <h3 className="text-sm font-bold">자재 폐기</h3>
                <p className="mt-1 text-2xs text-[#64748B] break-words">{disposeItem.name || disposeItem.item} · 현재 보유 {disposeItem.quantity} {disposeItem.unit || 'EA'}</p>
              </div>
              <button type="button" onClick={() => setDisposeItem(null)} disabled={disposeSubmitting} aria-label="닫기"><X className="h-4 w-4" /></button>
            </div>
            <form onSubmit={handleSubmitDispose} className="flex min-h-0 flex-1 flex-col text-xs">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
                <div>
                  <label className="mb-1 block font-semibold text-[#64748B]">폐기 수량</label>
                  <input type="number" inputMode="numeric" onFocus={e => e.target.select()} min="1" max={Number(disposeItem.quantity || 0)} step="1" required value={disposeQty} onChange={e => setDisposeQty(Number(e.target.value))} className="w-full rounded-md border border-[#E2E5E9] bg-[#F5F6F8] px-2.5 py-2 font-bold text-[#1F2937]" />
                  <p className="mt-1 text-2xs text-red-700">폐기 후 보유수량: {Math.max(0, Number(disposeItem.quantity || 0) - (Number(disposeQty) > 0 ? Number(disposeQty) : 0))} {disposeItem.unit || 'EA'}</p>
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-[#64748B]">폐기 사유 <span className="text-red-500">*</span></label>
                  <div className="flex flex-wrap gap-1.5">
                    {DISPOSE_REASONS.map(reason => (
                      <button key={reason} type="button" onClick={() => setDisposeReason(reason)} className={`rounded-full border px-3 py-2 text-xs font-semibold ${disposeReason === reason ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#E2E5E9] bg-white text-[#475569]'}`}>{reason}</button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-[#64748B]">메모 (선택)</label>
                  <textarea value={disposeMemo} onChange={e => setDisposeMemo(e.target.value)} rows={2} placeholder="상세 사유나 참고사항" className="w-full rounded-md border border-[#E2E5E9] bg-[#F5F6F8] px-2.5 py-2 text-[#1F2937]" />
                </div>
              </div>
              <div className="flex gap-2 border-t border-[#E2E5E9] px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
                <button type="button" disabled={disposeSubmitting} onClick={() => setDisposeItem(null)} className="flex-1 rounded-lg bg-gray-100 py-2.5 text-xs font-semibold text-[#64748B] hover:bg-gray-200 disabled:opacity-50">취소</button>
                <button type="submit" disabled={disposeSubmitting} className="flex-1 rounded-lg bg-red-600 py-2.5 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50">{disposeSubmitting ? '처리 중...' : '폐기 처리'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 최소 보유수량(부족 기준) 모달 */}
      {minQtyItem && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4" onClick={() => !minQtySaving && setMinQtyItem(null)}>
          <div className="w-full max-w-sm space-y-4 rounded-xl border border-[#E2E5E9] bg-white p-5 shadow-2xl text-[#1F2937]" onClick={event => event.stopPropagation()}>
            <div className="flex items-start justify-between">
              <div className="min-w-0">
                <h3 className="text-sm font-bold">최소 보유수량 설정</h3>
                <p className="mt-1 text-2xs text-[#64748B] break-words">{minQtyItem.name || minQtyItem.item} · 현재 보유 {minQtyItem.quantity} {minQtyItem.unit || 'EA'}</p>
              </div>
              <button type="button" onClick={() => setMinQtyItem(null)} disabled={minQtySaving} aria-label="닫기"><X className="h-4 w-4" /></button>
            </div>
            <form onSubmit={handleSubmitMinQty} className="space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-semibold text-[#64748B]">최소 보유수량</label>
                <input type="number" inputMode="numeric" onFocus={e => e.target.select()} min="0" step="1" autoFocus value={minQtyInput} onChange={e => setMinQtyInput(Number(e.target.value))} className="w-full rounded-md border border-[#E2E5E9] bg-[#F5F6F8] px-2.5 py-2 font-bold text-[#1F2937]" />
              </div>
              <div className="space-y-1 rounded-lg bg-[#F8FAFC] p-2.5 text-2xs text-[#475569]">
                <p><strong className="text-red-600">부족</strong>: {Number(minQtyInput) > 0 ? `${Number(minQtyInput)} 이하` : '기준을 입력하세요'}</p>
                <p><strong className="text-amber-600">주의</strong>: {Number(minQtyInput) > 0 ? `${Number(minQtyInput) + 1} ~ ${Math.floor(Number(minQtyInput) * CAUTION_RATIO)}` : '-'}</p>
                <p><strong className="text-emerald-600">정상</strong>: {Number(minQtyInput) > 0 ? `${Math.floor(Number(minQtyInput) * CAUTION_RATIO) + 1} 이상` : '0이면 기준 없이 정상으로 분류'}</p>
              </div>
              <div className="flex gap-2 pt-1">
                <button type="button" disabled={minQtySaving} onClick={() => setMinQtyItem(null)} className="flex-1 rounded-lg bg-gray-100 py-2 text-xs font-semibold text-[#64748B] hover:bg-gray-200 disabled:opacity-50">취소</button>
                <button type="submit" disabled={minQtySaving} className="flex-1 rounded-lg bg-[#243B5A] py-2 text-xs font-bold text-white hover:bg-[#1d3049] disabled:opacity-50">{minQtySaving ? '저장 중...' : '저장'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 기자재/소모성 추가 입고 모달 */}
      {inboundItem && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="bg-white rounded-xl border border-[#E2E5E9] max-w-sm w-full p-5 shadow-2xl space-y-4 text-[#1F2937]">
            <div className="flex justify-between items-center pb-2 border-b border-[#E2E5E9]">
              <div>
                <h3 className="text-sm font-bold">자재 입고</h3>
                <p className="text-2xs text-[#64748B] mt-1">{inboundItem.name || inboundItem.item} · 현재 보유 {inboundItem.quantity} {inboundItem.unit || 'EA'}</p>
              </div>
              <button type="button" onClick={() => setInboundItem(null)} disabled={inboundSubmitting}><X className="h-4 w-4" /></button>
            </div>
            <form onSubmit={handleSubmitInbound} className="space-y-3 text-xs">
              <div>
                <label className="block text-[#64748B] font-semibold mb-1">추가 입고 수량</label>
                <input type="number" inputMode="numeric" onFocus={e => e.target.select()} min="1" step="1" required autoFocus value={inboundQty} onChange={e => setInboundQty(Number(e.target.value))} className="w-full px-2.5 py-2 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" />
                <p className="text-2xs text-emerald-700 mt-1">입고 후 보유수량: {Number(inboundItem.quantity || 0) + (Number(inboundQty) > 0 ? Number(inboundQty) : 0)} {inboundItem.unit || 'EA'}</p>
              </div>
              <div>
                <label className="block text-[#64748B] font-semibold mb-1">메모 (선택)</label>
                <textarea value={inboundMemo} onChange={e => setInboundMemo(e.target.value)} rows={2} placeholder="입고 사유 또는 참고사항" className="w-full px-2.5 py-2 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937] resize-y" />
              </div>
              <div className="flex space-x-2 pt-3 border-t border-[#E2E5E9]">
                <button type="button" disabled={inboundSubmitting} onClick={() => setInboundItem(null)} className="flex-1 py-2 bg-gray-100 hover:bg-gray-200 text-[#64748B] font-semibold text-xs rounded-lg transition disabled:opacity-50">취소</button>
                <button type="submit" disabled={inboundSubmitting} className="flex-1 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs rounded-lg transition disabled:opacity-50">{inboundSubmitting ? '처리 중...' : '입고 처리'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {calibrationReturnItem && (
        <CalibrationReturn
          item={calibrationReturnItem}
          allItems={allInventory}
          userName={currentUser?.name || '작업자'}
          notify={showCenterToast}
          onClose={() => setCalibrationReturnItem(null)}
          onDone={async newName => {
            const sent = calibrationReturnItem;
            setCalibrationReturnItem(null);
            // 자재명을 바꿔 등록한 교체품도 보낸 자재와 같은 종류에 넣습니다.
            const kind = kindOfMaterial(sent.type, sent.category, String(sent.name || ''));
            if (newName && kind) {
              try {
                if (await syncMaterialKind(sent.type, sent.category, newName, kind, null)) await refreshItemSubCategoryRows();
              } catch (error: any) {
                showCenterToast('자재는 반입됐지만 종류 연결에 실패했습니다: ' + (error?.message || '알 수 없는 오류'));
              }
            }
            await fetchInventory();
            await fetchInventoryLogs();
          }}
        />
      )}

      {/* 자재 등록 / 수정 Sheet 모달 */}
      {showInventorySheet && (() => {
        // '교정'은 교정일자로 모아 보는 화면이라 새 자재의 카테고리로는 고르지 않습니다.
        const sheetCategories = (itemType === '고정' ? fixedSubCategories : consumableSubCategories).filter(name => name !== '교정' || itemCategory === '교정');
        const nameCategoryOptions = newCategoryName !== null ? [] : Array.from(new Set(itemSubCategoryRows.filter(row => row.inventory_type === itemType && row.parent_category === itemCategory && row.is_active !== false).map(row => String(row.name || '').trim()).filter(Boolean)));
        const needsTypeField = itemType === '고정' && newCategoryName === null && (itemCategory === 'VBT' || itemCategory === '압력계');
        // 종류를 실제로 나눠 쓰는 카테고리에서만 펼쳐 보입니다. ('무전기 > 무전기'처럼 이름이 같은 하나뿐이면 숨김)
        const usesKinds = nameCategoryOptions.some(name => name !== itemCategory) || Boolean(itemNameCategory) || newKindName !== null;
        const canUseKinds = (newCategoryName !== null || Boolean(itemCategory)) && itemCategory !== 'VBT';
        const plain = (value: unknown) => String(value || '').toLowerCase().replace(/\s/g, '');
        const typedName = plain(itemName);
        const similarItems = editingItem || itemType === 'CABIN' || typedName.length < 2 ? [] : inventoryList
          .filter(item => item.type === itemType && (plain(item.name).includes(typedName) || (plain(item.name).length >= 2 && typedName.includes(plain(item.name)))))
          .filter((item, index, list) => list.findIndex(other => plain(other.name) === plain(item.name) && other.category === item.category) === index)
          .sort((a, b) => Number(plain(b.name) === typedName) - Number(plain(a.name) === typedName))
          .slice(0, 3);
        const hasSameName = similarItems.some(item => plain(item.name) === typedName);
        const sameNameCount = editingItem && editingItem.type !== 'CABIN' ? inventoryList.filter(item => item.type === itemType && item.category === editingItem.category && item.name === editingItem.name).length : 0;
        return (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/40 backdrop-blur-xs sm:p-4" onClick={closeInventorySheet}>
          <div className="flex max-h-[92vh] w-full max-w-md flex-col rounded-t-2xl sm:rounded-xl border border-[#E2E5E9] bg-white text-[#1F2937] shadow-2xl" onClick={event => event.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-[#E2E5E9] px-4 py-3">
              <h3 className="text-sm font-bold">{editingItem ? '자재 정보 수정' : '신규 자재 등록'}</h3>
              <button type="button" onClick={closeInventorySheet} aria-label="닫기"><X className="h-4 w-4" /></button>
            </div>

            <form onSubmit={handleSubmitInventory} className="flex min-h-0 flex-1 flex-col text-xs">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
                <div>
                  <label className="mb-1 block font-semibold text-[#64748B]">구분</label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(['고정', '소모성', 'CABIN'] as MainTab[]).map(t => (
                      <button
                        key={t}
                        type="button"
                        disabled={!!editingItem}
                        onClick={() => {
                          setItemType(t);
                          if (t === '고정' || t === '소모성') {
                            const list = t === '고정' ? fixedSubCategories : consumableSubCategories;
                            if (!list.includes(itemCategory)) setItemCategory('');
                            setItemNameCategory('');
                            resetNewNames();
                          } else if (customCabinSheets.length === 0) {
                            void fetchCabinInventory(); // Sheet 목록은 CABIN을 처음 고를 때만 불러옵니다.
                          }
                        }}
                        className={`rounded-lg border py-2.5 text-xs font-bold ${itemType === t ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#E2E5E9] bg-[#F5F6F8] text-[#64748B]'} disabled:opacity-50`}
                      >
                        {t === '고정' ? '기자재' : t}
                      </button>
                    ))}
                  </div>
                </div>

              {itemType === 'CABIN' ? (
                <>
                  <div>
                    <label className="block text-[#64748B] font-semibold mb-1">Sheet <span className="text-red-500">*</span></label>
                    {loadingCabin && customCabinSheets.length === 0 && <p className="mb-1 text-2xs text-[#64748B]">Sheet 목록을 불러오는 중...</p>}
                    <ChipPick name="Sheet" options={customCabinSheets} value={cabinSheetName} onChange={setCabinSheetName}
                      newValue={newCabinSheetName} onNewChange={setNewCabinSheetName} newPlaceholder="예: #C10" />
                  </div>
                  <div>
                    <label className="block text-[#64748B] font-semibold mb-1">NO / 식별코드</label>
                    <input 
                      type="text" 
                      required 
                      value={itemCode} 
                      onChange={e => setItemCode(e.target.value)} 
                      className="w-full px-2.5 py-2 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" 
                    />
                  </div>
                  <div>
                    <label className="block text-[#64748B] font-semibold mb-1">품목명 (ITEM)</label>
                    <input 
                      type="text" 
                      required 
                      value={itemName} 
                      onChange={e => setItemName(e.target.value)} 
                      className="w-full px-2.5 py-2 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" 
                    />
                  </div>
                  <div className="rounded-lg border border-[#E2E5E9]">
                    <button type="button" aria-expanded={showMoreFields} onClick={() => setShowMoreFields(prev => !prev)} className="flex min-h-11 w-full items-center justify-between px-3 py-2.5 font-semibold text-[#475569]">
                      <span>추가 입력 <span className="font-normal text-[#94A3B8]">· 모델 · 시리얼 · 성적서 · 교정 · 위치</span></span>
                      {showMoreFields ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                    </button>
                    {showMoreFields && (<div className="space-y-3 border-t border-[#E2E5E9] px-3 py-3">
                  <div>
                    <label className="block text-[#64748B] font-semibold mb-1">제조사 및 모델명</label>
                    <input 
                      type="text" 
                      value={cabinMakerModel} 
                      onChange={e => setCabinMakerModel(e.target.value)} 
                      className="w-full px-2.5 py-2 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" 
                    />
                  </div>
                  <div>
                    <label className="block text-[#64748B] font-semibold mb-1">시리얼 번호 (SERIAL NO)</label>
                    <input 
                      type="text" 
                      value={cabinSerialNo} 
                      onChange={e => setCabinSerialNo(e.target.value)} 
                      className="w-full px-2.5 py-2 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" 
                    />
                  </div>
                  <div>
                    <label className="block text-[#64748B] font-semibold mb-1">성적서 번호 (CERT NO)</label>
                    <input 
                      type="text" 
                      value={cabinCertNo} 
                      onChange={e => setCabinCertNo(e.target.value)} 
                      className="w-full px-2.5 py-2 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" 
                    />
                  </div>
                  <div>
                    <label className="block text-[#64748B] font-semibold mb-1">교정일자</label>
                    <CalendarDatePicker value={cabinCalibrationDate} onChange={setCabinCalibrationDate} label="교정일자" className="w-full px-2.5 py-2 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" />
                  </div>
                  <div>
                    <label className="block text-[#64748B] font-semibold mb-1">구역 및 보관 위치</label>
                    <input 
                      type="text" 
                      value={cabinLocationSection} 
                      onChange={e => setCabinLocationSection(e.target.value)} 
                      className="w-full px-2.5 py-2 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" 
                    />
                  </div>
                    </div>)}
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <label className="mb-1 block font-semibold text-[#64748B]">자재명 <span className="text-red-500">*</span></label>
                    <input type="text" required aria-label="자재명" value={itemName} onChange={e => setItemName(e.target.value)} className="w-full px-2.5 py-2 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" />
                    {similarItems.length > 0 && (
                      <div className="mt-2 space-y-1.5 rounded-lg bg-[#F5F6F8] p-2">
                        <p className="text-2xs text-[#64748B]">비슷한 자재를 누르면 카테고리·종류·단위·위치를 그대로 가져옵니다.</p>
                        {similarItems.map(item => (
                          <button key={item.id} type="button" onClick={() => {
                            resetNewNames();
                            setItemCategory(item.category || '');
                            setItemNameCategory(kindOfMaterial(itemType, item.category || '', String(item.name || '')));
                            setItemUnit(item.unit || '');
                            setItemLocation(item.location || '');
                            setItemVbtType(item.vbt_type || '');
                            setItemMinQty(Number(item.min_quantity || 0));
                          }} className="flex min-h-10 w-full items-center justify-between gap-2 rounded-lg border border-[#E2E5E9] bg-white px-3 text-left">
                            <span className="min-w-0 truncate font-semibold">{item.name} <span className="font-normal text-[#64748B]">· {item.category}</span></span>
                            <span className="shrink-0 text-2xs font-bold text-[#2563EB]">가져오기</span>
                          </button>
                        ))}
                        {hasSameName && itemType === '소모성' && <p className="text-2xs font-semibold text-amber-800">같은 이름이 이미 있습니다. 수량만 늘리려면 등록하지 말고 목록에서 입고를 쓰세요.</p>}
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="mb-1 block font-semibold text-[#64748B]">카테고리 <span className="text-red-500">*</span></label>
                    <ChipPick name="카테고리" options={sheetCategories} value={itemCategory}
                      onChange={value => { if (value !== itemCategory) { setItemCategory(value); setItemNameCategory(''); setNewKindName(null); } }}
                      newValue={newCategoryName}
                      onNewChange={value => { if ((value === null) !== (newCategoryName === null)) { setItemNameCategory(''); setNewKindName(null); } setNewCategoryName(value); }}
                      newPlaceholder="새 카테고리 이름" labelOf={value => value === '교정' ? '교정 대상' : value} />
                  </div>

                  {canUseKinds && (usesKinds ? (
                    <div>
                      <label className="mb-1 block font-semibold text-[#64748B]">종류 <span className="font-normal text-[#94A3B8]">(안 골라도 등록됩니다)</span></label>
                      <ChipPick name="종류" options={nameCategoryOptions} value={itemNameCategory} onChange={setItemNameCategory}
                        newValue={newKindName} onNewChange={setNewKindName} newPlaceholder="새 종류 이름 (예: 스패너)" noneLabel="선택 안 함" />
                      {sameNameCount > 1 && <p className="mt-1 text-2xs text-[#64748B]">종류를 바꾸면 이름이 같은 자재 {sameNameCount}건에 함께 적용됩니다.</p>}
                    </div>
                  ) : (
                    <button type="button" onClick={() => setNewKindName('')} className="min-h-10 text-2xs font-semibold text-[#64748B] underline">이 카테고리를 종류별로 나누기 (선택)</button>
                  ))}

                  {needsTypeField && (
                    <div>
                      <label className="mb-1 block font-semibold text-[#64748B]">{itemCategory === '압력계' ? '구분' : 'VBT 타입'}</label>
                      <input type="text" placeholder={itemCategory === '압력계' ? '예: VBT, MINI 등' : '예: 1L, 2S 등'} value={itemVbtType} onChange={e => setItemVbtType(e.target.value)} className="w-full px-2.5 py-2 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" />
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="mb-1 block font-semibold text-[#64748B]">수량 <span className="text-red-500">*</span></label>
                      <input type="number" inputMode="numeric" onFocus={e => e.target.select()} min="0" required value={itemQuantity} onChange={e => setItemQuantity(Number(e.target.value))} className="w-full px-2.5 py-2 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" />
                    </div>
                    <div>
                      <label className="mb-1 block font-semibold text-[#64748B]">단위</label>
                      <input type="text" value={itemUnit} onChange={e => setItemUnit(e.target.value)} className="w-full px-2.5 py-2 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" />
                    </div>
                  </div>

                  {itemType === '소모성' && (
                    <div>
                      <label className="mb-1 block font-semibold text-[#64748B]">최소 보유수량 <span className="font-normal text-[#94A3B8]">(이 수량 이하면 '부족')</span></label>
                      <input type="number" inputMode="numeric" onFocus={e => e.target.select()} min="0" step="1" value={itemMinQty} onChange={e => setItemMinQty(Number(e.target.value))} className="w-full px-2.5 py-2 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" />
                    </div>
                  )}

                  <div className="rounded-lg border border-[#E2E5E9]">
                    <button type="button" aria-expanded={showMoreFields} onClick={() => setShowMoreFields(prev => !prev)} className="flex min-h-11 w-full items-center justify-between px-3 py-2.5 font-semibold text-[#475569]">
                      <span>추가 입력 <span className="font-normal text-[#94A3B8]">· 위치 · 시리얼{itemType === '고정' ? ' · 교정' : ''}</span></span>
                      {showMoreFields ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                    </button>
                    {showMoreFields && (
                      <div className="space-y-3 border-t border-[#E2E5E9] px-3 py-3">
                        <div>
                          <label className="mb-1 block font-semibold text-[#64748B]">보관 장소 / 위치</label>
                          <input type="text" value={itemLocation} onChange={e => setItemLocation(e.target.value)} className="w-full px-2.5 py-2 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" />
                        </div>

                        {itemType === '고정' && (
                          <div className="space-y-2 rounded-lg border border-[#E2E5E9] bg-[#F8FAFC] p-2.5">
                            <label className="flex cursor-pointer items-center gap-2 font-semibold text-[#475569]">
                              <input
                                type="checkbox"
                                checked={itemNeedsCalibration}
                                onChange={checkedEvent => {
                                  const checked = checkedEvent.target.checked;
                                  setItemNeedsCalibration(checked);
                                  if (!checked) { setItemCalDate(''); setItemNextCalDate(''); }
                                }}
                                className="h-3.5 w-3.5 rounded accent-[#243B5A]"
                              />
                              교정관리 대상 자재
                            </label>
                            {itemNeedsCalibration && (
                              <div className="grid grid-cols-2 gap-2">
                                <div>
                                  <label className="mb-1 block font-semibold text-[#64748B]">교정일자</label>
                                  <CalendarDatePicker value={itemCalDate} onChange={handleCalibrationDateChange} label="교정일자" className="w-full rounded-md border border-[#E2E5E9] bg-white px-2.5 py-2 text-[#1F2937]" />
                                </div>
                                <div>
                                  <label className="mb-1 block font-semibold text-[#64748B]">차기 교정예정일</label>
                                  <CalendarDatePicker value={itemNextCalDate} onChange={setItemNextCalDate} label="차기 교정예정일" className="w-full rounded-md border border-[#E2E5E9] bg-white px-2.5 py-2 text-[#1F2937]" />
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                        <div>
                          <label className="mb-1 block font-semibold text-[#64748B]">시리얼 번호 (S/N)</label>
                          <input type="text" value={itemSerialNo} onChange={e => setItemSerialNo(e.target.value)} className="w-full px-2.5 py-2 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]" />
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}

                {editingItem && (
                  <button
                    type="button"
                    onClick={() => {
                      // 같은 내용으로 새 자재를 등록합니다. 식별 값(시리얼/코드)만 비웁니다.
                      setEditingItem(null);
                      setItemSerialNo('');
                      setItemCode('');
                      setCabinSerialNo('');
                      setCabinCertNo('');
                      showCenterToast('복사 모드입니다. 달라지는 값만 바꿔서 저장하세요.');
                    }}
                    className="w-full rounded-lg border border-dashed border-[#CBD5E1] py-2.5 text-2xs font-semibold text-[#475569]"
                  >
                    이 자재를 복사해서 새로 등록
                  </button>
                )}
              </div>

              <div className="flex gap-2 border-t border-[#E2E5E9] bg-white px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
                {editingItem && (
                  <button type="button" onClick={() => handleDeleteInventory(editingItem)} className="rounded-lg bg-red-100 px-3 py-2.5 text-xs font-semibold text-red-600 transition hover:bg-red-200">삭제</button>
                )}
                {!editingItem && (
                  <button type="submit" data-keep="1" disabled={savingInventory} className="flex-1 disabled:opacity-50 rounded-lg border border-[#243B5A] py-2.5 text-xs font-bold text-[#243B5A]">저장 후 계속 추가</button>
                )}
                <button type="submit" disabled={savingInventory} className="flex-1 rounded-lg bg-[#243B5A] py-2.5 text-xs font-bold text-white transition hover:bg-[#1d3049] disabled:opacity-50">{savingInventory ? '저장 중...' : '저장'}</button>
              </div>
            </form>
          </div>
        </div>
        );
      })()}

      {/* 불출/사용 처리 모달 */}
      {showLogSheet && targetItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="bg-white rounded-xl border border-[#E2E5E9] max-w-sm w-full max-h-[92dvh] overflow-y-auto p-5 shadow-2xl space-y-4 text-[#1F2937]">
            <div className="flex justify-between items-center pb-2 border-b border-[#E2E5E9]">
              <h3 className="text-sm font-bold">{logType === '소모성 사용' ? '자재 사용' : logType} 등록</h3>
              <button onClick={() => setShowLogSheet(false)}><X className="h-4 w-4" /></button>
            </div>

            <form onSubmit={handleSubmitLog} className="space-y-3 text-xs">
              <div className="bg-[#F5F6F8] p-2.5 rounded-md border border-[#E2E5E9] space-y-1">
                <span className="text-2xs text-[#64748B] block">선택 품목</span>
                <p className="font-bold text-[#1F2937]">{targetItem.name || targetItem.item}</p>
                <p className="text-2xs text-[#64748B]">자재코드: <strong className="font-mono text-[#243B5A]">{targetItem.code || targetItem.no || '-'}</strong></p>
                <p className="text-2xs text-[#64748B]">현재 보유 재고: {targetItem.quantity} {targetItem.unit}</p>
              </div>

              <div>
                <label className="block text-[#64748B] font-semibold mb-1">수량</label>
                <input 
                  type="number" inputMode="numeric" onFocus={e => e.target.select()} 
                  min="1" 
                  max={(logType === '반납' || logType === '교정 반입') ? undefined : Math.max(1, Number(targetItem.quantity) || 0)}
                  required 
                  value={logQty} 
                  onChange={e => setLogQty(Number(e.target.value))} 
                  className="w-full px-2.5 py-1.5 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937] font-bold" 
                />
              </div>

              {(logType === '불출' || logType === '소모성 사용') && targetItem.type !== 'CABIN' ? (
                <UsageMemoPicker value={logMemo} onChange={setLogMemo} isAdmin={isAdmin} />
              ) : (
                <div>
                  <label className="block text-[#64748B] font-semibold mb-1">사유 / 사용 목적 / 메모</label>
                  <input
                    type="text"
                    placeholder="예: 2번 탱크 불출"
                    value={logMemo}
                    onChange={e => setLogMemo(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]"
                  />
                </div>
              )}

              <div className="flex space-x-2 pt-2">
                <button type="button" onClick={() => setShowLogSheet(false)} className="flex-1 py-2 bg-gray-100 hover:bg-gray-200 text-[#64748B] font-semibold text-xs rounded-lg transition">취소</button>
                <button type="submit" disabled={logSubmitting} className="flex-1 py-2 bg-[#243B5A] hover:bg-[#1d3049] text-white font-semibold text-xs rounded-lg transition disabled:opacity-50">{logSubmitting ? '처리 중...' : '등록 확정'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 선택된 자재 일괄 처리 플로팅 액션 바 */}
      <div
        className={`fixed inset-x-0 bottom-0 z-[55] px-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-2 transition-all duration-300 ease-out ${((inventoryTab === '고정' && selectedFixedIds.length > 0) || (inventoryTab === '소모성' && selectedConsumableIds.length > 0) || (inventoryTab === 'CABIN' && selectedCabinIds.length > 0)) ? 'translate-y-0 opacity-100' : 'translate-y-full opacity-0 pointer-events-none'}`}
        aria-hidden={!((inventoryTab === '고정' && selectedFixedIds.length > 0) || (inventoryTab === '소모성' && selectedConsumableIds.length > 0) || (inventoryTab === 'CABIN' && selectedCabinIds.length > 0))}
      >
        <div className="mx-auto flex w-full max-w-xl flex-col gap-2 rounded-2xl border border-[#D8DEE8] bg-white/95 p-3 shadow-[0_-8px_30px_rgba(15,23,42,0.16)] backdrop-blur-sm sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-4">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 sm:justify-start">
            {(inventoryTab === '고정' || inventoryTab === '소모성') && (
              <div className="flex min-w-0 items-center gap-1.5">
                <label className="shrink-0 text-2xs sm:text-xs font-semibold text-[#64748B]">카테고리</label>
                <Select
                  value={(inventoryTab === '고정' ? selectedFixedSubCategory : selectedConsumableCategory) || '전체 보기'}
                  onValueChange={(value) => {
                    if (inventoryTab === '고정') {
                      setSelectedFixedSubCategory(value);
                      if (value === 'VBT') setSelectedVbtSubCategory('1L');
                    } else {
                      setSelectedConsumableCategory(value);
                    }
                    setSelectedItemSubCategory('전체 보기');
                    setSearchQuery('');
                    setShowCategoryHome(false);
                    // 선택된 품목과 수량은 카테고리 이동 후에도 유지합니다.
                  }}
                >
                  <SelectTrigger aria-label="플로팅바 카테고리 이동" className="h-8 w-[118px] sm:w-[150px] min-w-0 border-[#E2E5E9] bg-white px-2 text-2xs font-semibold text-[#243B5A]">
                    <SelectValue placeholder="카테고리 이동" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="전체 보기">전체 보기</SelectItem>
                    {(inventoryTab === '고정' ? fixedSubCategories : consumableSubCategories).map(cat => <SelectItem key={cat} value={cat}>{cat === '교정' ? '교정 대상' : cat}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            <span className="text-xs sm:text-sm font-bold text-[#243B5A] whitespace-nowrap">
              {inventoryTab === '고정' ? selectedFixedIds.length : inventoryTab === '소모성' ? selectedConsumableIds.length : selectedCabinIds.length}건 선택됨
            </span>
            <button type="button" onClick={() => { setSelectedFixedIds([]); setSelectedConsumableIds([]); setSelectedCabinIds([]); }} className="px-2.5 py-1.5 rounded-lg border border-[#E2E5E9] bg-[#F8FAFC] text-2xs sm:text-xs font-semibold text-[#64748B] hover:bg-[#EEF0F3] whitespace-nowrap">선택 해제</button>
          </div>
          <div className={`grid gap-2 ${inventoryTab === 'CABIN' ? 'grid-cols-2' : 'grid-cols-1'} sm:flex sm:flex-1 sm:justify-end`}>
            {inventoryTab === 'CABIN' && <>
              <button type="button" onClick={() => setShowCabinBatchModal(true)} className="min-h-11 w-full rounded-xl bg-[#243B5A] px-2 py-2.5 text-xs sm:text-sm font-bold leading-tight text-white shadow-sm transition hover:bg-[#1d3049] whitespace-normal break-keep">일괄 불출 ({selectedCabinIds.length})</button>
              <button type="button" onClick={() => setShowCabinBatchReturnModal(true)} className="min-h-11 w-full rounded-xl bg-blue-600 px-2 py-2.5 text-xs sm:text-sm font-bold leading-tight text-white shadow-sm transition hover:bg-blue-700 whitespace-normal break-keep">일괄 반납 ({selectedCabinIds.length})</button>
            </>}
          </div>
        </div>
      </div>

      {isAdmin && (
        <ConsumableUsageReport
          open={showUsageReport}
          onClose={() => setShowUsageReport(false)}
          items={inventoryList.filter(item => item.type === '소모성')}
          categories={Array.from(new Set([
            ...inventoryList.filter(item => item.type === '소모성').map(item => String(item.category || '기타').trim() || '기타'),
            ...consumableSubCategories,
          ])).filter(Boolean).sort((a, b) => a.localeCompare(b, 'ko-KR'))}
          onDownload={(report) => exportInventoryExcel('소모성', report)}
        />
      )}
    </div>
  );
}
