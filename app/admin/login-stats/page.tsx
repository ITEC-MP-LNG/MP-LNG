'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { callHrUsersApi, type LoginStat } from '@/lib/hrUsersApi';
import { Shield, ArrowLeft, RefreshCw, UserCheck } from 'lucide-react';
import { useAppDialog } from '@/components/AppDialog';

const formatKoreaDateTime = (value: string | null) =>
  value
    ? new Date(value).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    : '기록 없음';

export default function AdminLoginStatsPage() {
  const appDialog = useAppDialog();
  const [users, setUsers] = useState<LoginStat[]>([]);
  const [loading, setLoading] = useState(true);
  const router = useRouter();

  const fetchUserStats = async () => {
    setLoading(true);
    try {
      const { loginStats } = await callHrUsersApi({ action: 'login-stats' });
      setUsers(loginStats || []);
    } catch (err) {
      console.error('로그인 통계 불러오기 실패:', err);
      appDialog.alert('불러오기 실패', err instanceof Error ? err.message : '데이터를 불러오는 중 오류가 발생했습니다.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchUserStats();
  }, []);

  return (
    <div className="min-h-screen bg-[#F5F6F8] p-3 sm:p-6 font-sans">
      {appDialog.dialog}
      <div className="max-w-4xl mx-auto space-y-6">
        
        {/* 상단 헤더 */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-4 sm:p-5 rounded-xl border border-[#E2E5E9] shadow-xs">
          <div className="flex items-center space-x-3">
            <div className="h-10 w-10 bg-[#243B5A]/10 text-[#243B5A] rounded-lg flex items-center justify-center">
              <Shield className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold text-[#1F2937]">직원 로그인 현황</h1>
              <p className="text-xs text-[#64748B]">관리자만 볼 수 있습니다. 최근 로그인 순서입니다.</p>
            </div>
          </div>
          <div className="flex items-center space-x-2">
            <button
              onClick={fetchUserStats}
              className="flex items-center space-x-1 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-[#1F2937] rounded-lg text-xs font-semibold transition cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>새로고침</span>
            </button>
            <button
              onClick={() => router.push('/main')}
              className="flex items-center space-x-1 px-3 py-2 bg-[#243B5A] hover:bg-[#1d3049] text-white rounded-lg text-xs font-semibold transition cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>메인으로</span>
            </button>
          </div>
        </div>

        {/* 목록 테이블 카드 */}
        <div className="bg-white rounded-xl border border-[#E2E5E9] shadow-xs overflow-hidden">
          <div className="p-4 border-b border-[#E2E5E9] bg-slate-50 flex items-center justify-between">
            <span className="text-xs font-semibold text-[#1F2937] flex items-center gap-1.5">
              <UserCheck className="h-4 w-4 text-[#243B5A]" />
              전체 등록 사용자 목록 ({users.length}명)
            </span>
          </div>

          {loading ? (
            <div className="p-12 text-center text-xs text-[#64748B]">데이터를 불러오는 중입니다...</div>
          ) : users.length === 0 ? (
            <div className="p-12 text-center text-xs text-[#64748B]">등록된 사용자가 없습니다.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full whitespace-nowrap text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#F5F6F8] text-[#64748B] border-b border-[#E2E5E9]">
                    <th className="py-3 px-4 font-semibold">사번 (ID)</th>
                    <th className="py-3 px-4 font-semibold">이름</th>
                    <th className="py-3 px-4 font-semibold">마지막 로그인</th>
                    <th className="py-3 px-4 font-semibold">부서</th>
                    <th className="py-3 px-4 font-semibold">권한</th>
                    <th className="py-3 px-4 font-semibold text-right">누적 로그인 횟수</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E5E9]">
                  {users.map((user) => (
                    <tr key={user.id} className="hover:bg-slate-50/50 transition">
                      <td className="py-3 px-4 font-medium text-[#1F2937]">{user.id}</td>
                      <td className="py-3 px-4 font-semibold text-[#1F2937]">{user.name}</td>
                      <td className="py-3 px-4 text-[#1F2937]">{formatKoreaDateTime(user.last_login_at)}</td>
                      <td className="py-3 px-4 text-[#64748B]">{user.department || '-'}</td>
                      <td className="py-3 px-4">
                        <span className={`px-2 py-0.5 rounded-full text-2xs font-bold ${user.role === 'ADMIN' ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-700'}`}>
                          {user.role || 'USER'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right font-bold text-[#243B5A]">
                        {user.login_count || 0} 회
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

      </div>
    </div>
  );
}