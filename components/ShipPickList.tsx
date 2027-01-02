// 배치도 아래의 호선 목록. 지도 아이콘이 작거나 겹쳐도 여기서 바로 고를 수 있습니다.
type Props = {
  ships: { id: string; ship_no: string; dock?: string | null }[];
  selectedId: string | null;
  onSelect: (id: string) => void;
};

export default function ShipPickList({ ships, selectedId, onSelect }: Props) {
  if (ships.length === 0) return null;
  return (
    <div className="space-y-2 rounded-xl border border-[#E2E5E9] bg-white p-2.5">
      <h3 className="text-sm font-bold text-[#1F2937]">호선 목록 <span className="text-xs font-semibold text-[#475569]">{ships.length}척</span></h3>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
        {ships.map((ship) => (
          <button
            key={ship.id}
            type="button"
            onClick={() => onSelect(ship.id)}
            className={`min-h-11 rounded-lg border px-3 py-1.5 text-left ${selectedId === ship.id ? 'border-[#243B5A] bg-[#243B5A]/10' : 'border-[#E2E5E9] bg-white hover:bg-[#F5F6F8]'}`}
          >
            <span className="block text-sm font-bold text-[#243B5A]">{ship.ship_no}</span>
            <span className="block truncate text-xs text-[#475569]">{ship.dock || '위치 미입력'}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
