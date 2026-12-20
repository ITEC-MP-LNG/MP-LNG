'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Sparkles,
  Upload,
  X,
  FileText,
  CheckCircle2,
  Trash2,
  Pencil,
  Tags,
  ImageIcon,
} from 'lucide-react';
import ProcedureCalculators from '@/components/ProcedureCalculators';
import { useAppDialog } from '@/components/AppDialog';

type SourceItem = {
  docCode: string;
  docTitle: string;
  chunkCode: string;
  score: number;
};

type ExcerptItem = {
  docCode: string;
  docTitle: string;
  content: string;
  isFigure?: boolean;
};

type ProcedureSummary = {
  docCode: string;
  docTitle: string;
  activeCount: number;
  totalCount: number;
};

type SynonymItem = {
  id: string;
  group_label?: string | null;
  terms: string[];
};

type FigureItem = {
  id: string;
  title: string;
  caption: string | null;
  keywords: string[];
  url: string;
  docCode: string | null;
  page: number | null;
};

// 브라우저에서 webp로 변환 (긴 변 최대 1800px). 실패하면 원본 그대로 올립니다.
async function convertToWebp(file: File): Promise<File> {
  try {
    const bitmap = await createImageBitmap(file);
    const maxSide = 1800;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();
    const blob: Blob | null = await new Promise((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/webp', 0.85)
    );
    if (!blob) return file;
    const ext = blob.type === 'image/webp' ? 'webp' : blob.type === 'image/png' ? 'png' : 'jpg';
    return new File([blob], `figure.${ext}`, { type: blob.type });
  } catch {
    return file;
  }
}

type Props = {
  open: boolean;
  onClose: () => void;
  isAdmin: boolean;
  userId?: string;
  userEmail?: string;
};

export default function ProcedureAiModal({
  open,
  onClose,
  isAdmin,
}: Props) {
  // 브라우저 기본 alert/confirm 대신 앱 공용 알림창을 씁니다.
  const appDialog = useAppDialog();
  const [view, setView] = useState<'ask' | 'calc' | 'admin'>('ask');
  const [question, setQuestion] = useState('');
  const [docCode, setDocCode] = useState('');
  const [answer, setAnswer] = useState('');
  const [sources, setSources] = useState<SourceItem[]>([]);
  const [excerpts, setExcerpts] = useState<ExcerptItem[]>([]);
  const [aiNotice, setAiNotice] = useState('');
  const [askedMode, setAskedMode] = useState<'ai' | 'search'>('ai');
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState('');

  // 관리자 전용 PDF 업로드 상태
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadCode, setUploadCode] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [analyzeFigures, setAnalyzeFigures] = useState(false);
  // 글꼴 문제로 추출되지 않은 줄을 AI가 PDF를 다시 읽어 채움
  const [supplementText, setSupplementText] = useState(false);
  const [uploadWarning, setUploadWarning] = useState('');
  const [figurePreview, setFigurePreview] = useState('');

  // 관리자 등록 절차서 목록 / 이름 변경 / 삭제 상태
  const [procedures, setProcedures] = useState<ProcedureSummary[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [managingCode, setManagingCode] = useState<string | null>(null);
  const [manageMessage, setManageMessage] = useState('');

  // 관리자 동의어·약어 추가/삭제 상태
  const [synonyms, setSynonyms] = useState<SynonymItem[]>([]);
  const [synLabel, setSynLabel] = useState('');
  const [synTermsInput, setSynTermsInput] = useState('');
  const [savingSyn, setSavingSyn] = useState(false);
  const [synMessage, setSynMessage] = useState('');

  // 답변에 딸려 오는 그림 / 확대 보기
  const [figures, setFigures] = useState<FigureItem[]>([]);
  const [zoomFigure, setZoomFigure] = useState<FigureItem | null>(null);

  // 관리자: 그림 등록·목록
  const [figList, setFigList] = useState<FigureItem[]>([]);
  const [figFile, setFigFile] = useState<File | null>(null);
  const [figPreview, setFigPreview] = useState('');
  const [figInfo, setFigInfo] = useState('');
  const [figTitle, setFigTitle] = useState('');
  const [figKeywords, setFigKeywords] = useState('');
  const [figCaption, setFigCaption] = useState('');
  const [figDocCode, setFigDocCode] = useState('');
  const [figPage, setFigPage] = useState('');
  const [editingFigId, setEditingFigId] = useState<string | null>(null);
  const [savingFig, setSavingFig] = useState(false);
  const [figMessage, setFigMessage] = useState('');

  // 관리자 목록은 모달을 처음 열 때 한 번만 불러옵니다. (열 때마다 다시 조회하지 않음)
  const adminLoadedRef = useRef(false);

  const loadProcedures = useCallback(async () => {
    if (!open || !isAdmin) return;
    setLoadingDocs(true);
    try {
      const res = await fetch('/api/procedure-manage', { cache: 'no-store' });
      const data = await res.json();
      if (res.ok && Array.isArray(data.procedures)) {
        setProcedures(data.procedures);
      } else {
        adminLoadedRef.current = false;
        setManageMessage(data?.error || '절차서 목록을 불러오지 못했습니다.');
      }
    } catch {
      adminLoadedRef.current = false;
    } finally {
      setLoadingDocs(false);
    }
  }, [open, isAdmin]);

  const loadSynonyms = useCallback(async () => {
    if (!open || !isAdmin) return;
    try {
      const res = await fetch('/api/procedure-synonyms', { cache: 'no-store' });
      const data = await res.json();
      if (res.ok && Array.isArray(data.synonyms)) {
        setSynonyms(data.synonyms);
      } else {
        adminLoadedRef.current = false;
        setSynMessage(data?.error || '동의어 목록을 불러오지 못했습니다.');
      }
    } catch {
      adminLoadedRef.current = false;
    }
  }, [open, isAdmin]);

  const loadFigures = useCallback(async () => {
    if (!open || !isAdmin) return;
    try {
      const res = await fetch('/api/procedure-figures', { cache: 'no-store' });
      const data = await res.json();
      if (res.ok && Array.isArray(data.figures)) {
        setFigList(data.figures);
      } else {
        setFigMessage(data?.error || '그림 목록을 불러오지 못했습니다.');
      }
    } catch {
      setFigMessage('그림 목록을 불러오지 못했습니다.');
    }
  }, [open, isAdmin]);

  useEffect(() => {
    if (!open || !isAdmin || adminLoadedRef.current) return;
    adminLoadedRef.current = true;
    loadProcedures();
    loadSynonyms();
    loadFigures();
  }, [open, isAdmin, loadProcedures, loadSynonyms, loadFigures]);

  useEffect(() => {
    if (!figFile) {
      setFigPreview('');
      return;
    }
    const url = URL.createObjectURL(figFile);
    setFigPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [figFile]);

  if (!open) return null;

  async function handlePickFigureFile(file: File | null) {
    setFigMessage('');
    if (!file) {
      setFigFile(null);
      setFigInfo('');
      return;
    }
    if (!file.type.startsWith('image/')) {
      setFigMessage('이미지 파일만 선택할 수 있습니다.');
      return;
    }
    const converted = await convertToWebp(file);
    setFigFile(converted);
    setFigInfo(
      `${converted.type.replace('image/', '').toUpperCase()} · ${(converted.size / 1024).toFixed(0)}KB (원본 ${(file.size / 1024).toFixed(0)}KB)`
    );
    if (!figTitle.trim()) {
      setFigTitle(file.name.replace(/\.[^.]+$/, ''));
    }
  }

  function resetFigureForm() {
    setFigFile(null);
    setFigInfo('');
    setFigTitle('');
    setFigKeywords('');
    setFigCaption('');
    setFigDocCode('');
    setFigPage('');
    setEditingFigId(null);
  }

  function startEditFigure(fig: FigureItem) {
    setEditingFigId(fig.id);
    setFigFile(null);
    setFigInfo('');
    setFigTitle(fig.title);
    setFigKeywords((fig.keywords || []).join(', '));
    setFigCaption(fig.caption || '');
    setFigDocCode(fig.docCode || '');
    setFigPage(fig.page ? String(fig.page) : '');
    setFigMessage('');
  }

  async function handleSaveFigure(e: React.FormEvent) {
    e.preventDefault();
    if (savingFig) return;
    if (!figTitle.trim()) {
      setFigMessage('그림 이름을 입력해 주세요.');
      return;
    }
    setSavingFig(true);
    setFigMessage('');
    try {
      let res: Response;
      if (editingFigId) {
        res = await fetch('/api/procedure-figures', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: editingFigId,
            title: figTitle,
            keywords: figKeywords,
            caption: figCaption,
            docCode: figDocCode,
            page: figPage,
          }),
        });
      } else {
        if (!figFile) {
          setFigMessage('이미지를 선택해 주세요.');
          return;
        }
        const fd = new FormData();
        fd.append('file', figFile);
        fd.append('title', figTitle);
        fd.append('keywords', figKeywords);
        fd.append('caption', figCaption);
        fd.append('docCode', figDocCode);
        fd.append('page', figPage);
        res = await fetch('/api/procedure-figures', { method: 'POST', body: fd });
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFigMessage(data?.error || '저장하지 못했습니다.');
        return;
      }
      setFigMessage(editingFigId ? '수정했습니다.' : '등록했습니다. 바로 질문에서 검색됩니다.');
      resetFigureForm();
      await loadFigures();
    } catch {
      setFigMessage('네트워크 오류가 발생했습니다.');
    } finally {
      setSavingFig(false);
    }
  }

  function handleDeleteFigure(fig: FigureItem) {
    appDialog.confirm(
      '그림 삭제',
      `"${fig.title}" 그림을 삭제할까요? 이미지 파일도 함께 삭제됩니다.`,
      () => { void deleteFigure(); },
      { confirmLabel: '삭제', danger: true }
    );

    async function deleteFigure() {
    setSavingFig(true);
    try {
      const res = await fetch('/api/procedure-figures', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: fig.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFigMessage(data?.error || '삭제하지 못했습니다.');
        return;
      }
      if (editingFigId === fig.id) resetFigureForm();
      setFigMessage('삭제했습니다.');
      await loadFigures();
    } catch {
      setFigMessage('네트워크 오류가 발생했습니다.');
    } finally {
      setSavingFig(false);
    }
    }
  }

  async function runAsk(mode: 'ai' | 'search') {
    if (!question.trim() || asking) return;

    setAsking(true);
    setAskError('');
    setAnswer('');
    setSources([]);
    setExcerpts([]);
    setFigures([]);
    setAiNotice('');
    setAskedMode(mode);

    try {
      const res = await fetch('/api/procedure-ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: question.trim(),
          docCode: docCode.trim() || null,
          mode,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        setAskError(data?.error || '질의 처리 중 오류가 발생했습니다.');
        return;
      }

      setAnswer(data.answer || '');
      setSources(Array.isArray(data.sources) ? data.sources : []);
      setExcerpts(Array.isArray(data.excerpts) ? data.excerpts : []);
      setFigures(Array.isArray(data.figures) ? data.figures : []);
      setAiNotice(data.aiMessage || '');
    } catch {
      setAskError('네트워크 오류가 발생했습니다.');
    } finally {
      setAsking(false);
    }
  }

  function handleAsk(e: React.FormEvent) {
    e.preventDefault();
    void runAsk('ai');
  }

  // 서버(procedure-upload)와 같은 규칙으로 문서 코드를 미리 계산해, 같은 코드가 있으면 교체 여부를 묻습니다.
  function predictDocCode(file: File, customCode: string) {
    const baseName = (file.name || '').replace(/\.[^.]+$/, '').trim();
    return (customCode.trim() || baseName)
      .toUpperCase()
      .replace(/[^A-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
  }

  function handleUploadPdf(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin || !uploadFile || uploading) return;

    const predicted = predictDocCode(uploadFile, uploadCode);
    const existing = predicted ? procedures.find((p) => p.docCode === predicted) : undefined;
    if (existing) {
      appDialog.confirm(
        '절차서 교체',
        `문서 코드 ${existing.docCode} ("${existing.docTitle}")가 이미 등록되어 있습니다.\n새 PDF로 교체하시겠습니까? 기존 내용은 더 이상 검색되지 않습니다.`,
        () => { void doUploadPdf(); },
        { confirmLabel: '교체', danger: false }
      );
      return;
    }
    void doUploadPdf();
  }

  async function doUploadPdf() {
    if (!isAdmin || !uploadFile || uploading) return;

    setUploading(true);
    setUploadStatus('');
    setUploadError('');
    setUploadWarning('');
    setFigurePreview('');
    setManageMessage('');

    try {
      const formData = new FormData();
      formData.append('file', uploadFile);
      if (uploadTitle.trim()) formData.append('docTitle', uploadTitle.trim());
      if (uploadCode.trim()) formData.append('docCode', uploadCode.trim());
      if (analyzeFigures) formData.append('analyzeFigures', '1');
      if (supplementText) formData.append('supplementText', '1');

      const res = await fetch('/api/procedure-upload', {
        method: 'POST',
        body: formData,
      });

      if (res.status === 413) {
        const msg = 'PDF 용량이 너무 큽니다. (서버 업로드 한도 약 4.5MB) PDF를 압축하거나 나누어 올려 주세요.';
        setUploadError(msg);
        appDialog.alert('업로드 실패', msg);
        return;
      }

      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        const msg = data?.error || 'PDF 업로드에 실패했습니다.';
        setUploadError(msg);
        appDialog.alert('업로드 실패', msg);
        return;
      }

      const doneText =
        `${data.docTitle} (${data.docCode})\n${data.chunkCount}개 조각으로 저장했습니다.` +
        (data.figureChunkCount ? `\n그림·도표 ${data.figureChunkCount}개 포함` : '') +
        (supplementText ? `\nAI 본문 보완: ${data.supplementChunkCount ? `빠진 줄 ${data.supplementChunkCount}개 조각 추가` : '빠진 줄 없음'}` : '');
      const warnings = [data.figureWarning, data.supplementWarning].filter(Boolean).join('\n');
      setUploadStatus(`등록 완료: ${data.docTitle} (${data.chunkCount}개 조각)`);
      appDialog.alert(
        '업로드 완료',
        doneText + (warnings ? `\n\n${warnings}` : '') + (data.supplementPreview ? `\n\n[보완된 내용]\n${data.supplementPreview}` : '')
      );
      setUploadWarning(warnings);
      setFigurePreview(data.figurePreview || '');
      setUploadFile(null);
      setUploadTitle('');
      setUploadCode('');
      await loadProcedures();
    } catch {
      setUploadError('PDF 업로드 중 네트워크 오류가 발생했습니다.');
      appDialog.alert('업로드 실패', 'PDF 업로드 중 네트워크 오류가 발생했습니다.');
    } finally {
      setUploading(false);
    }
  }

  async function handleRenameProcedure(targetCode: string) {
    if (!isAdmin || !editingTitle.trim() || managingCode) return;
    setManagingCode(targetCode);
    setManageMessage('');

    try {
      const res = await fetch('/api/procedure-manage', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          docCode: targetCode,
          newTitle: editingTitle.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        appDialog.alert('이름 변경 실패', data?.error || '절차서명 변경에 실패했습니다.');
        return;
      }

      setEditingCode(null);
      setEditingTitle('');
      appDialog.alert('이름 변경 완료', `절차서명이 "${editingTitle.trim()}"(으)로 변경되었습니다.`);
      await loadProcedures();
    } catch {
      appDialog.alert('이름 변경 실패', '절차서명 변경 중 오류가 발생했습니다.');
    } finally {
      setManagingCode(null);
    }
  }

  function handleDeleteProcedure(targetCode: string, targetTitle: string) {
    if (!isAdmin || managingCode) return;
    appDialog.confirm(
      '절차서 삭제',
      `"${targetTitle}" (${targetCode}) 절차서를 삭제하시겠습니까?\n삭제하면 복구할 수 없고, 다시 쓰려면 PDF를 새로 올려야 합니다.`,
      () => { void doDeleteProcedure(targetCode, targetTitle); },
      { confirmLabel: '삭제' }
    );
  }

  async function doDeleteProcedure(targetCode: string, targetTitle: string) {
    if (!isAdmin) return;
    setManagingCode(targetCode);
    setManageMessage('');

    try {
      const res = await fetch('/api/procedure-manage', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          docCode: targetCode,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        appDialog.alert('삭제 실패', data?.error || '절차서 삭제에 실패했습니다.');
        return;
      }

      if (docCode.trim() === targetCode) {
        setDocCode('');
      }
      appDialog.alert('삭제 완료', `"${targetTitle}" 절차서가 삭제되었습니다.`);
      await loadProcedures();
    } catch {
      appDialog.alert('삭제 실패', '절차서 삭제 중 오류가 발생했습니다.');
    } finally {
      setManagingCode(null);
    }
  }

  async function handleAddSynonym(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin || !synTermsInput.trim() || savingSyn) return;
    setSavingSyn(true);
    setSynMessage('');

    try {
      const res = await fetch('/api/procedure-synonyms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          groupLabel: synLabel.trim() || null,
          rawTerms: synTermsInput.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        appDialog.alert('동의어 추가 실패', data?.error || '동의어 추가에 실패했습니다.');
        return;
      }

      setSynLabel('');
      setSynTermsInput('');
      appDialog.alert('동의어 추가 완료', '동의어·약어 묶음이 추가되었습니다.');
      await loadSynonyms();
    } catch {
      appDialog.alert('동의어 추가 실패', '동의어 추가 중 오류가 발생했습니다.');
    } finally {
      setSavingSyn(false);
    }
  }

  function handleDeleteSynonym(syn: SynonymItem) {
    if (!isAdmin || savingSyn) return;
    appDialog.confirm(
      '동의어 삭제',
      `"${syn.group_label || '묶음'}: ${(syn.terms || []).join(', ')}"\n이 동의어·약어 묶음을 삭제하시겠습니까?`,
      () => { void doDeleteSynonym(syn.id); },
      { confirmLabel: '삭제' }
    );
  }

  async function doDeleteSynonym(synId: string) {
    if (!isAdmin) return;
    setSavingSyn(true);
    setSynMessage('');

    try {
      const res = await fetch('/api/procedure-synonyms', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: synId }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        appDialog.alert('동의어 삭제 실패', data?.error || '동의어 삭제에 실패했습니다.');
        return;
      }
      appDialog.alert('동의어 삭제 완료', '동의어·약어 묶음이 삭제되었습니다.');
      await loadSynonyms();
    } catch {
      appDialog.alert('동의어 삭제 실패', '동의어 삭제 중 오류가 발생했습니다.');
    } finally {
      setSavingSyn(false);
    }
  }

  const uniqueSourceTitles = Array.from(
    new Set(sources.map((s) => s.docTitle).filter(Boolean))
  );

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="절차서 AI"
        className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[#E2E5E9] bg-white text-[#1F2937] shadow-xl"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[#E2E5E9] px-4 py-3.5 sm:px-5">
          <div className="flex items-center gap-2">
            <div className="rounded-lg bg-[#243B5A]/10 p-2 text-[#243B5A]">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-[#1F2937] sm:text-base">
                절차서 AI 질의응답
              </h2>
              <p className="text-[11px] text-[#64748B]">
                {isAdmin
                  ? '관리자 모드 · 절차서 질의 및 PDF·동의어 관리'
                  : '직원 모드 · 등록된 절차서 기준 질의'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="절차서 AI 닫기"
            className="cursor-pointer rounded-lg p-1.5 text-[#64748B] transition hover:bg-[#F5F6F8] hover:text-[#1F2937]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
          {/* 상단 탭: 질문 / 계산기 / 관리(관리자만). 관리 도구를 별도 탭으로 옮겨 질문칸이 바로 보이게 합니다. */}
          <div className={`grid ${isAdmin ? 'grid-cols-3' : 'grid-cols-2'} gap-1 rounded-lg bg-[#F5F6F8] p-1`} role="group" aria-label="절차서 AI 화면 전환">
            {(isAdmin
              ? ([['ask', '절차서 질문'], ['calc', 'Pressure 계산기'], ['admin', '관리']] as const)
              : ([['ask', '절차서 질문'], ['calc', 'Pressure 계산기']] as const)
            ).map(([v, label]) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => setView(v)}
                className={`cursor-pointer rounded-md py-1.5 text-xs font-bold ${view === v ? 'bg-white text-[#243B5A] shadow-sm' : 'text-[#64748B]'}`}
              >
                {label}
              </button>
            ))}
          </div>

          {view === 'calc' && <ProcedureCalculators />}

          {/* 관리 탭: PDF 업로드 · 등록 절차서 · 동의어 · 그림 */}
          {isAdmin && view === 'admin' && (
            <>
              <form
                onSubmit={handleUploadPdf}
                className="space-y-3 rounded-xl border border-[#E2E5E9] bg-[#F5F6F8] p-3.5"
              >
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#243B5A]">
                    <Upload className="h-3.5 w-3.5" />
                    관리자 절차서 PDF 업로드
                  </span>
                  <span className="text-[10px] text-[#64748B]">PDF 전용</span>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    value={uploadTitle}
                    onChange={(e) => setUploadTitle(e.target.value)}
                    placeholder="절차서명 (비우면 파일명 사용)"
                    className="h-9 rounded-lg border border-[#E2E5E9] bg-white px-3 text-xs text-[#1F2937] outline-none focus:border-[#243B5A]"
                  />
                  <input
                    type="text"
                    value={uploadCode}
                    onChange={(e) => setUploadCode(e.target.value)}
                    placeholder="문서 코드 (비우면 자동 생성)"
                    className="h-9 rounded-lg border border-[#E2E5E9] bg-white px-3 text-xs text-[#1F2937] outline-none focus:border-[#243B5A]"
                  />
                </div>

                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-dashed border-[#CBD5E1] bg-white px-3 py-2 text-xs text-[#475569] hover:border-[#243B5A]">
                  <span className="flex items-center gap-1.5 truncate">
                    <FileText className="h-4 w-4 shrink-0 text-[#243B5A]" />
                    <span className="truncate">
                      {uploadFile ? uploadFile.name : '업로드할 PDF 파일 선택'}
                    </span>
                  </span>
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    className="hidden"
                    onChange={(e) => {
                      const selected = e.target.files?.[0] || null;
                      setUploadFile(selected);
                      setUploadStatus('');
                      setUploadError('');
                    }}
                  />
                </label>

                <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-[#E2E5E9] bg-white px-3 py-2 text-[11px] text-[#475569]">
                  <input
                    type="checkbox"
                    checked={analyzeFigures}
                    onChange={(e) => setAnalyzeFigures(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 accent-[#243B5A]"
                  />
                  <span>
                    그림·도표 분석 포함 (Gemini 1회 사용 · 스캔 PDF도 읽음)
                    <span className="block text-[10px] text-[#64748B]">
                      PDF가 AI 서비스로 전송됩니다. 대외비 문서는 켜지 마세요.
                    </span>
                  </span>
                </label>

                <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-[#E2E5E9] bg-white px-3 py-2 text-[11px] text-[#475569]">
                  <input
                    type="checkbox"
                    checked={supplementText}
                    onChange={(e) => setSupplementText(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 accent-[#243B5A]"
                  />
                  <span>
                    AI 본문 보완 (Gemini 1회 사용 · 글꼴 문제로 빠진 글자 채우기)
                    <span className="block text-[10px] text-[#64748B]">
                      AI가 PDF를 다시 읽어, 텍스트 추출에서 빠진 줄만 추가로 저장합니다. PDF가 AI 서비스로 전송됩니다.
                    </span>
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={!uploadFile || uploading}
                  className="w-full cursor-pointer rounded-lg bg-[#243B5A] py-2 text-xs font-bold text-white transition hover:bg-[#1B2F49] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {uploading ? 'PDF 분석 및 저장 중...' : '절차서 PDF 업로드'}
                </button>

                {uploadError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                    {uploadError}
                  </div>
                )}

                {uploadStatus && (
                  <div className="flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>{uploadStatus}</span>
                  </div>
                )}

                {uploadWarning && (
                  <div className="rounded-lg bg-[#F5F6F8] px-2.5 py-1.5 text-[11px] font-medium text-[#243B5A]">
                    {uploadWarning}
                  </div>
                )}

                {figurePreview && (
                  <details className="rounded-lg border border-[#E2E5E9] bg-white px-3 py-2 text-[11px] text-[#475569]">
                    <summary className="cursor-pointer font-bold text-[#243B5A]">
                      그림·도표 분석 결과 확인 (AI가 읽은 값이 맞는지 확인하세요)
                    </summary>
                    <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words">
                      {figurePreview}
                    </pre>
                  </details>
                )}
              </form>

              <div className="space-y-2 rounded-xl border border-[#E2E5E9] bg-white p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#1F2937]">
                    등록된 절차서 관리
                  </span>
                  <span className="text-[11px] text-[#64748B]">
                    {loadingDocs ? '불러오는 중...' : `${procedures.length}건`}
                  </span>
                </div>

                {manageMessage && (
                  <div className="rounded-lg bg-[#F5F6F8] px-2.5 py-1.5 text-[11px] font-medium text-[#243B5A]">
                    {manageMessage}
                  </div>
                )}

                {procedures.length === 0 ? (
                  <p className="py-2 text-xs text-[#64748B]">
                    등록된 절차서가 없습니다.
                  </p>
                ) : (
                  <div className="max-h-36 space-y-1.5 overflow-y-auto">
                    {procedures.map((proc) => (
                      <div
                        key={proc.docCode}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-3 py-2 text-xs"
                      >
                        {editingCode === proc.docCode ? (
                          <div className="flex flex-1 items-center gap-1.5">
                            <input
                              type="text"
                              value={editingTitle}
                              onChange={(e) => setEditingTitle(e.target.value)}
                              className="h-7 flex-1 rounded border border-[#243B5A] bg-white px-2 text-xs text-[#1F2937] outline-none"
                            />
                            <button
                              type="button"
                              disabled={managingCode === proc.docCode}
                              onClick={() => handleRenameProcedure(proc.docCode)}
                              className="rounded bg-[#243B5A] px-2.5 py-1 text-[11px] font-bold text-white"
                            >
                              저장
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingCode(null);
                                setEditingTitle('');
                              }}
                              className="rounded border border-[#E2E5E9] bg-white px-2 py-1 text-[11px] text-[#64748B]"
                            >
                              취소
                            </button>
                          </div>
                        ) : (
                          <>
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-bold text-[#1F2937]">
                                {proc.docTitle}
                              </div>
                              <div className="text-[10px] text-[#64748B]">
                                {proc.docCode} · 활성 {proc.activeCount}조각
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingCode(proc.docCode);
                                  setEditingTitle(proc.docTitle);
                                }}
                                title="절차서명 변경"
                                className="rounded p-1.5 text-[#475569] hover:bg-white hover:text-[#243B5A]"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={managingCode === proc.docCode}
                                onClick={() =>
                                  handleDeleteProcedure(proc.docCode, proc.docTitle)
                                }
                                title="절차서 삭제"
                                className="rounded p-1.5 text-[#475569] hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-2.5 rounded-xl border border-[#E2E5E9] bg-white p-3.5">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#1F2937]">
                    <Tags className="h-3.5 w-3.5 text-[#243B5A]" />
                    동의어·약어 추가 (쉼표로 구분)
                  </span>
                  <span className="text-[11px] text-[#64748B]">
                    추가 {synonyms.length}건
                  </span>
                </div>

                <form onSubmit={handleAddSynonym} className="space-y-2">
                  <input
                    type="text"
                    value={synLabel}
                    onChange={(e) => setSynLabel(e.target.value)}
                    placeholder="구분명 (선택, 예: 진공시험)"
                    className="h-8 w-full rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-3 text-xs text-[#1F2937] outline-none focus:border-[#243B5A] focus:bg-white"
                  />
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={synTermsInput}
                      onChange={(e) => setSynTermsInput(e.target.value)}
                      placeholder="예: 진공, 진공도, vt, vacuum"
                      className="h-8 flex-1 rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-3 text-xs text-[#1F2937] outline-none focus:border-[#243B5A] focus:bg-white"
                    />
                    <button
                      type="submit"
                      disabled={savingSyn || !synTermsInput.trim()}
                      className="cursor-pointer rounded-lg bg-[#243B5A] px-3 text-xs font-bold text-white hover:bg-[#1B2F49] disabled:opacity-50"
                    >
                      추가
                    </button>
                  </div>
                </form>

                {synMessage && (
                  <div className="rounded-lg bg-[#F5F6F8] px-2.5 py-1.5 text-[11px] font-medium text-[#243B5A]">
                    {synMessage}
                  </div>
                )}

                {synonyms.length > 0 && (
                  <div className="max-h-28 space-y-1 overflow-y-auto">
                    {synonyms.map((syn) => (
                      <div
                        key={syn.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-2.5 py-1.5 text-[11px]"
                      >
                        <span className="truncate text-[#1F2937]">
                          <strong>{syn.group_label || '묶음'}:</strong>{' '}
                          {(syn.terms || []).join(', ')}
                        </span>
                        <button
                          type="button"
                          disabled={savingSyn}
                          onClick={() => handleDeleteSynonym(syn)}
                          title="동의어 묶음 삭제"
                          className="shrink-0 rounded p-1 text-[#64748B] hover:bg-white hover:text-red-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="space-y-2.5 rounded-xl border border-[#E2E5E9] bg-white p-3.5">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#1F2937]">
                    <ImageIcon className="h-3.5 w-3.5 text-[#243B5A]" />
                    절차서 그림 등록 (그래프·플로우차트)
                  </span>
                  <span className="text-[11px] text-[#64748B]">등록 {figList.length}장</span>
                </div>

                <form onSubmit={handleSaveFigure} className="space-y-2">
                  {!editingFigId && (
                    <div>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={(e) => void handlePickFigureFile(e.target.files?.[0] || null)}
                        className="block w-full text-[11px] text-[#1F2937] file:mr-2 file:rounded-lg file:border-0 file:bg-[#243B5A] file:px-3 file:py-1.5 file:text-[11px] file:font-bold file:text-white"
                      />
                      {figPreview && (
                        <div className="mt-1.5 flex items-center gap-2">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={figPreview} alt="미리보기" className="h-16 w-24 rounded border border-[#E2E5E9] bg-white object-contain" />
                          <span className="text-[10px] text-[#64748B]">{figInfo} (webp로 자동 변환)</span>
                        </div>
                      )}
                    </div>
                  )}
                  <input
                    type="text"
                    value={figTitle}
                    onChange={(e) => setFigTitle(e.target.value)}
                    placeholder="그림 이름 (예: PBGT 펌핑 곡선)"
                    className="h-8 w-full rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-3 text-xs text-[#1F2937] outline-none focus:border-[#243B5A] focus:bg-white"
                  />
                  <input
                    type="text"
                    value={figKeywords}
                    onChange={(e) => setFigKeywords(e.target.value)}
                    placeholder="키워드 쉼표로 (예: pbgt, 펌핑, 진공도달, vacuum rate curve, -800)"
                    className="h-8 w-full rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-3 text-xs text-[#1F2937] outline-none focus:border-[#243B5A] focus:bg-white"
                  />
                  <input
                    type="text"
                    value={figCaption}
                    onChange={(e) => setFigCaption(e.target.value)}
                    placeholder="설명 (선택, 그림 아래에 표시)"
                    className="h-8 w-full rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-3 text-xs text-[#1F2937] outline-none focus:border-[#243B5A] focus:bg-white"
                  />
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={figDocCode}
                      onChange={(e) => setFigDocCode(e.target.value)}
                      placeholder="문서 코드(선택)"
                      className="h-8 flex-1 rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-3 text-xs text-[#1F2937] outline-none focus:border-[#243B5A] focus:bg-white"
                    />
                    <input
                      type="text"
                      inputMode="numeric"
                      value={figPage}
                      onChange={(e) => setFigPage(e.target.value)}
                      placeholder="쪽수"
                      className="h-8 w-16 rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-3 text-xs text-[#1F2937] outline-none focus:border-[#243B5A] focus:bg-white"
                    />
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="submit"
                      disabled={savingFig || !figTitle.trim() || (!editingFigId && !figFile)}
                      className="flex-1 cursor-pointer rounded-lg bg-[#243B5A] py-2 text-xs font-bold text-white hover:bg-[#1B2F49] disabled:opacity-50"
                    >
                      {savingFig ? '저장 중...' : editingFigId ? '수정 저장' : '그림 등록'}
                    </button>
                    {(editingFigId || figFile) && (
                      <button
                        type="button"
                        onClick={resetFigureForm}
                        className="cursor-pointer rounded-lg border border-[#E2E5E9] bg-white px-3 text-xs font-bold text-[#64748B]"
                      >
                        취소
                      </button>
                    )}
                  </div>
                </form>

                {figMessage && (
                  <div className="rounded-lg bg-[#F5F6F8] px-2.5 py-1.5 text-[11px] font-medium text-[#243B5A]">
                    {figMessage}
                  </div>
                )}

                {figList.length > 0 && (
                  <div className="max-h-56 space-y-1 overflow-y-auto">
                    {figList.map((fig) => (
                      <div
                        key={fig.id}
                        className="flex items-center gap-2 rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] p-1.5 text-[11px]"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={fig.url}
                          alt={fig.title}
                          loading="lazy"
                          onClick={() => setZoomFigure(fig)}
                          className="h-10 w-14 shrink-0 cursor-pointer rounded border border-[#E2E5E9] bg-white object-contain"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-bold text-[#1F2937]">{fig.title}</div>
                          <div className="truncate text-[10px] text-[#64748B]">
                            {(fig.keywords || []).join(', ') || '키워드 없음'}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={savingFig}
                          onClick={() => startEditFigure(fig)}
                          title="수정"
                          className="shrink-0 rounded p-1 text-[#64748B] hover:bg-white hover:text-[#243B5A]"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={savingFig}
                          onClick={() => void handleDeleteFigure(fig)}
                          title="삭제"
                          className="shrink-0 rounded p-1 text-[#64748B] hover:bg-white hover:text-red-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {view === 'ask' && (
            <>
          <form onSubmit={handleAsk} className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-bold text-[#1F2937]">
                문서 코드 필터 (선택 · 비우면 전체 활성 절차서 자동 검색)
              </label>
              <input
                type="text"
                value={docCode}
                onChange={(e) => setDocCode(e.target.value)}
                placeholder="예: PRO-01 또는 비워두기"
                className="h-9 w-full rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-3 text-xs text-[#1F2937] outline-none focus:border-[#243B5A] focus:bg-white"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-[#1F2937]">
                절차서 질문(최대 5개)
              </label>
              <textarea
                rows={3}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="절차서 관련된 질문만 답변 가능합니다. 실수할 수 도 있습니다."
                className="w-full resize-none rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] p-3 text-xs text-[#1F2937] outline-none focus:border-[#243B5A] focus:bg-white"
              />
            </div>

            <button
              type="submit"
              disabled={!question.trim() || asking}
              className="w-full cursor-pointer rounded-lg bg-[#243B5A] py-2.5 text-xs font-bold text-white transition hover:bg-[#1B2F49] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {asking && askedMode === 'ai' ? '절차서 검색 및 답변 생성 중...' : '질문하기'}
            </button>
            <button
              type="button"
              onClick={() => void runAsk('search')}
              disabled={!question.trim() || asking}
              className="w-full cursor-pointer rounded-lg border border-[#243B5A] bg-white py-2 text-xs font-bold text-[#243B5A] transition hover:bg-[#F5F6F8] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {asking && askedMode === 'search' ? '원문 검색 중...' : '원문만 보기 (AI 사용 안 함)'}
            </button>
          </form>

          {askError && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-700">
              {askError}
            </div>
          )}

          {aiNotice && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-700">
              {aiNotice}
            </div>
          )}

          {figures.length > 0 && (
            <section className="space-y-2.5 rounded-xl border border-[#E2E5E9] bg-white p-3.5">
              <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#243B5A]">
                <ImageIcon className="h-3.5 w-3.5" />
                관련 그림 {figures.length}건 (눌러서 확대)
              </div>
              <div className="space-y-3">
                {figures.map((fig) => (
                  <div key={fig.id} className="space-y-1">
                    <div className="text-xs font-bold text-[#1F2937]">{fig.title}</div>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={fig.url}
                      alt={fig.title}
                      loading="lazy"
                      onClick={() => setZoomFigure(fig)}
                      className="w-full cursor-zoom-in rounded-lg border border-[#E2E5E9] bg-white object-contain"
                    />
                    {(fig.caption || fig.docCode || fig.page) && (
                      <div className="text-[11px] text-[#64748B]">
                        {fig.caption}
                        {(fig.docCode || fig.page) && (
                          <span>
                            {fig.caption ? ' · ' : ''}
                            {fig.docCode}
                            {fig.page ? ` p.${fig.page}` : ''}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {answer && (
            <section className="space-y-2.5 rounded-xl border border-[#E2E5E9] bg-[#F5F6F8] p-3.5">
              <div className="whitespace-pre-wrap text-xs leading-relaxed text-[#1F2937] sm:text-sm">
                {answer}
              </div>

              {uniqueSourceTitles.length > 0 && (
                <div className="border-t border-[#E2E5E9] pt-2 text-[11px] text-[#64748B]">
                  참고 절차서: {uniqueSourceTitles.join(', ')}
                </div>
              )}
            </section>
          )}

          {excerpts.length > 0 && (
            <section className="space-y-2 rounded-xl border border-[#E2E5E9] bg-white p-3.5">
              <details open={askedMode === 'search' || Boolean(aiNotice)}>
                <summary className="cursor-pointer text-xs font-bold text-[#243B5A]">
                  절차서 원문 발췌 {excerpts.length}건 (번역 대조용)
                </summary>
                <div className="mt-2 space-y-2">
                  {excerpts.map((ex, idx) => (
                    <div
                      key={`${ex.docCode}-${idx}`}
                      className="rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] p-2.5"
                    >
                      <div className="mb-1 text-[10px] font-bold text-[#64748B]">
                        {ex.docTitle}
                        {ex.isFigure ? ' · 그림/도표 분석(AI가 읽은 내용)' : ''}
                      </div>
                      <div className="whitespace-pre-wrap break-words text-[11px] leading-relaxed text-[#1F2937]">
                        {ex.content}
                      </div>
                    </div>
                  ))}
                </div>
              </details>
            </section>
          )}
            </>
          )}
        </div>
      </div>
      {zoomFigure && (
        <div
          className="fixed inset-0 z-[10000] flex flex-col bg-black/85"
          onClick={() => setZoomFigure(null)}
        >
          <div className="flex items-center justify-between gap-2 px-4 py-3 text-white">
            <span className="truncate text-sm font-bold">{zoomFigure.title}</span>
            <div className="flex shrink-0 items-center gap-3">
              <a
                href={zoomFigure.url}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="text-xs underline"
              >
                새 탭에서 열기
              </a>
              <button
                type="button"
                onClick={() => setZoomFigure(null)}
                className="rounded p-1 hover:bg-white/10"
                aria-label="닫기"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-auto p-2" onClick={(e) => e.stopPropagation()}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={zoomFigure.url}
              alt={zoomFigure.title}
              className="mx-auto max-h-full max-w-full rounded bg-white object-contain"
            />
          </div>
        </div>
      )}
      {appDialog.dialog}
    </div>
  );
}
