'use client';

// 칩 목록에서 하나를 고르거나, '+ 새로'를 눌러 그 자리에서 새 이름을 적습니다. 저장은 부모 폼이 한 번에 처리합니다.
export default function ChipPick({ name, options, value, onChange, newValue, onNewChange, newPlaceholder, noneLabel, labelOf }: {
  name: string;
  options: string[];
  value: string;
  onChange: (value: string) => void;
  /** null이면 목록에서 고르는 중, 문자열이면 새 이름을 적는 중 */
  newValue: string | null;
  onNewChange: (value: string | null) => void;
  newPlaceholder: string;
  /** 넣으면 '선택 안 함' 칩이 맨 앞에 나옵니다. */
  noneLabel?: string;
  labelOf?: (value: string) => string;
}) {
  const chip = (on: boolean) => `min-h-10 rounded-full border px-3.5 text-xs font-semibold ${on ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#E2E5E9] bg-white text-[#475569]'}`;
  return (
    <div role="group" aria-label={name} className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {(noneLabel ? ['', ...options] : options).map(option => {
          const on = newValue === null && value === option;
          return (
            <button key={option || '(없음)'} type="button" aria-pressed={on} className={chip(on)}
              onClick={() => { onNewChange(null); onChange(option); }}>
              {option ? (labelOf ? labelOf(option) : option) : noneLabel}
            </button>
          );
        })}
        <button type="button" aria-pressed={newValue !== null}
          onClick={() => onNewChange(newValue === null ? '' : null)}
          className={`min-h-10 rounded-full border border-dashed px-3.5 text-xs font-bold ${newValue !== null ? 'border-[#243B5A] bg-[#EEF4FB] text-[#243B5A]' : 'border-[#94A3B8] bg-white text-[#243B5A]'}`}>
          {newValue === null ? '+ 새로' : '새로 만들기 취소'}
        </button>
      </div>
      {newValue !== null && (
        <input type="text" autoFocus required value={newValue} placeholder={newPlaceholder} aria-label={`새 ${name} 이름`}
          onChange={event => onNewChange(event.target.value)}
          // 이름만 적고 엔터를 눌렀을 때 자재까지 저장되지 않게 합니다.
          onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}
          className="w-full rounded-md border border-[#243B5A] bg-white px-2.5 py-2.5 text-[#1F2937]" />
      )}
    </div>
  );
}
