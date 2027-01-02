'use client';

import { SHIP_MONITOR_ENABLED } from '@/lib/shipMonitor';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { LogIn, User, Lock, Eye, EyeOff } from 'lucide-react';
import clsx from 'clsx';
import { twMerge } from 'tailwind-merge';
import { DialogCard } from '@/components/TopLayer';

function cn(...inputs: (string | undefined | null | false)[]) {
  return twMerge(clsx(inputs));
}

export default function LoginPage() {
  const [userCode, setUserCode] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [changePasswordLoading, setChangePasswordLoading] = useState(false);
  const [alertMessage, setAlertMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  // 비밀번호 칸에서 Caps Lock 상태를 확인합니다. (물리 키보드 기준, 키를 누르거나 칸을 클릭할 때 판별)
  const [capsLockOn, setCapsLockOn] = useState(false);
  const checkCapsLock = (e: React.KeyboardEvent<HTMLInputElement> | React.PointerEvent<HTMLInputElement>) => {
    // 자동완성 등 일부 이벤트에는 getModifierState가 없습니다.
    if (typeof e.nativeEvent.getModifierState !== 'function') return;
    setCapsLockOn(e.nativeEvent.getModifierState('CapsLock'));
  };

const handleLogin = async (e: React.FormEvent) => {
  e.preventDefault();

  if (!userCode.trim() || !password.trim()) {
    setAlertMessage('아이디와 비밀번호를 모두 입력해주세요.');
    return;
  }

  setLoading(true);

  try {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      credentials: 'include',
      body: JSON.stringify({
        userCode: userCode.trim(),
        password: password.trim(),
      }),
    });

    const result = await response.json();

    if (!response.ok || !result.success) {
      setAlertMessage(
        result.error || '로그인 중 오류가 발생했습니다.'
      );
      return;
    }

    // 서버에서 전달받은 안전한 사용자 정보만 저장
    const userInfo = {
      ...result.user,
    };
    const needsPasswordChange = Boolean(userInfo.must_change_password);
    setMustChangePassword(needsPasswordChange);

    localStorage.setItem('user', JSON.stringify(userInfo));
    localStorage.setItem('currentUser', JSON.stringify(userInfo));

    setAlertMessage(
      needsPasswordChange
        ? `${userInfo.name}님 로그인 되었습니다. 보안을 위해 새 비밀번호를 먼저 설정해주세요.`
        : `${userInfo.name}님 로그인 되었습니다!`
    );

  } catch (err: unknown) {
    console.error('로그인 최종 에러:', err);

    setAlertMessage(
      err instanceof Error
        ? err.message
        : '로그인 중 오류가 발생했습니다.'
    );
  } finally {
    setLoading(false);
  }
};


  // 최초 로그인 또는 관리자가 임시 비밀번호를 재발급한 경우 새 비밀번호 설정
  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();

    if (newPassword.length < 8) {
      setAlertMessage('새 비밀번호는 8자 이상으로 입력해주세요.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setAlertMessage('새 비밀번호와 확인 비밀번호가 일치하지 않습니다.');
      return;
    }
    if (newPassword === password) {
      setAlertMessage('현재 임시 비밀번호와 다른 비밀번호를 설정해주세요.');
      return;
    }

    setChangePasswordLoading(true);
    try {
      const response = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          currentPassword: password,
          newPassword,
        }),
      });
      const result = await response.json();

      if (!response.ok || !result.success) {
        setAlertMessage(result.error || '비밀번호 변경에 실패했습니다.');
        return;
      }

      const savedUser = JSON.parse(localStorage.getItem('user') || '{}');
      const updatedUser = { ...savedUser, must_change_password: false };
      localStorage.setItem('user', JSON.stringify(updatedUser));
      localStorage.setItem('currentUser', JSON.stringify(updatedUser));
      setMustChangePassword(false);
      setPassword(newPassword);
      setNewPassword('');
      setConfirmNewPassword('');
      setAlertMessage('비밀번호가 안전하게 변경되었습니다. 확인을 누르면 메인 화면으로 이동합니다.');
    } catch (err: unknown) {
      setAlertMessage(
        err instanceof Error ? err.message : '비밀번호 변경 중 오류가 발생했습니다.'
      );
    } finally {
      setChangePasswordLoading(false);
    }
  };


  return (
    <div className="relative isolate min-h-screen flex items-center justify-center bg-[#F5F6F8] px-4 py-12 sm:px-6 lg:px-8 font-sans">
      {/* 배경 사진: 화면 색에 섞이도록 옅게 깔아 둡니다. 진하기는 opacity 값으로 조절 (0.12~0.24 권장) */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 -z-10 bg-cover bg-center"
        style={{ backgroundImage: "url('/login.webp')", opacity: 0.3 }}
      />
      <div className="max-w-md w-full bg-white/55 backdrop-blur-md p-8 rounded-xl border border-white/70 shadow-[0_8px_30px_rgba(15,23,42,0.08)] space-y-6">
        
        {/* Header Section */}
        <div className="text-center space-y-3">
          <div 
            className="mx-auto h-12 w-12 bg-[#243B5A]/10 rounded-xl flex items-center justify-center border border-[#243B5A]/20"
          >
            <LogIn className="h-6 w-6 text-[#243B5A]" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-[#1F2937] tracking-tight">
              통합 현장 관리 SYSTEM
            </h2>
            <p className="text-xs text-[#64748B] mt-1 font-medium">
              Enterprise Work Management Portal
            </p>
          </div>
        </div>

        {/* Login Form / 최초 비밀번호 변경 */}
        {mustChangePassword ? (
          <form className="space-y-4" onSubmit={handleChangePassword}>
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-800">
              최초 로그인 또는 임시 비밀번호로 로그인했습니다. 계속 사용하려면 본인만 아는 새 비밀번호를 설정해야 합니다.
            </div>
            <div>
              <label htmlFor="newPassword" className="mb-1.5 block text-xs font-semibold text-[#1F2937]">새 비밀번호 (8자 이상)</label>
              <input
                id="newPassword"
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                onKeyDown={checkCapsLock}
                onKeyUp={checkCapsLock}
                onPointerDown={checkCapsLock}
                onBlur={() => setCapsLockOn(false)}
                className="block w-full rounded-lg border border-white/80 bg-white/45 px-3 py-2 text-xs text-[#1F2937] focus:border-[#243B5A] focus:outline-hidden focus:ring-1 focus:ring-[#243B5A]"
                placeholder="새 비밀번호를 입력하세요"
              />
            </div>
            <div>
              <label htmlFor="confirmNewPassword" className="mb-1.5 block text-xs font-semibold text-[#1F2937]">새 비밀번호 확인</label>
              <input
                id="confirmNewPassword"
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                onKeyDown={checkCapsLock}
                onKeyUp={checkCapsLock}
                onPointerDown={checkCapsLock}
                onBlur={() => setCapsLockOn(false)}
                className="block w-full rounded-lg border border-white/80 bg-white/45 px-3 py-2 text-xs text-[#1F2937] focus:border-[#243B5A] focus:outline-hidden focus:ring-1 focus:ring-[#243B5A]"
                placeholder="새 비밀번호를 다시 입력하세요"
              />
              {capsLockOn && (
                <p role="status" className="mt-1.5 text-2xs font-semibold text-amber-700">
                  Caps Lock이 켜져 있습니다. 비밀번호가 대문자로 입력될 수 있습니다.
                </p>
              )}
            </div>
            <button
              type="submit"
              disabled={changePasswordLoading}
              className={cn(
                "w-full flex justify-center items-center py-2.5 px-4 rounded-lg text-xs font-semibold text-white bg-[#243B5A] hover:bg-[#1d3049] transition shadow-xs cursor-pointer",
                changePasswordLoading && "opacity-70 cursor-not-allowed"
              )}
            >
              {changePasswordLoading ? '변경 처리 중...' : '새 비밀번호 저장'}
            </button>
          </form>
        ) : (
        <form className="space-y-4" onSubmit={handleLogin}>
          <div className="space-y-3">
            <div>
              <label htmlFor="userCode" className="block text-xs font-semibold text-[#1F2937] mb-1.5">
                아이디 <span className="text-[#64748B] font-normal">(사번 : 예: W123456 / 대소문자 구분 없음)</span>
              </label>
              <div className="relative rounded-lg shadow-2xs">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                  <User className="h-4 w-4 text-[#64748B]" />
                </div>
                <input
                  id="userCode"
                  name="userCode"
                  type="text"
                  required
                  value={userCode}
                  onChange={(e) => setUserCode(e.target.value)}
                  className="block w-full pl-9 pr-3 py-2 bg-white/45 border border-white/80 rounded-lg text-xs text-[#1F2937] placeholder-[#64748B]/60 focus:bg-white/85 focus:border-[#243B5A] focus:ring-1 focus:ring-[#243B5A] focus:outline-hidden transition font-medium"
                  placeholder="아이디를 입력하세요"
                />
              </div>
            </div>

            <div>
              <label htmlFor="password" className="block text-xs font-semibold text-[#1F2937] mb-1.5">
                비밀번호
              </label>
              <div className="relative rounded-lg shadow-2xs">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                  <Lock className="h-4 w-4 text-[#64748B]" />
                </div>
                <input
                  id="password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={checkCapsLock}
                  onKeyUp={checkCapsLock}
                  onPointerDown={checkCapsLock}
                  onBlur={() => setCapsLockOn(false)}
                  className="block w-full pl-9 pr-10 py-2 bg-white/45 border border-white/80 rounded-lg text-xs text-[#1F2937] placeholder-[#64748B]/60 focus:bg-white/85 focus:border-[#243B5A] focus:ring-1 focus:ring-[#243B5A] focus:outline-hidden transition font-medium"
                  placeholder="비밀번호를 입력하세요"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute inset-y-0 right-0 pr-3 flex items-center text-[#64748B] hover:text-[#1F2937] cursor-pointer"
                  tabIndex={-1}
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
              {capsLockOn && (
                <p role="status" className="mt-1.5 text-2xs font-semibold text-amber-700">
                  Caps Lock이 켜져 있습니다. 비밀번호가 대문자로 입력될 수 있습니다.
                </p>
              )}
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className={cn(
              "w-full flex justify-center items-center py-2.5 px-4 border border-transparent text-xs font-semibold rounded-lg text-white bg-[#243B5A] hover:bg-[#1d3049] focus:outline-hidden focus:ring-2 focus:ring-offset-1 focus:ring-[#243B5A] transition shadow-xs cursor-pointer",
              loading && "opacity-70 cursor-not-allowed"
            )}
          >
            {loading ? '인증 처리 중...' : '로그인'}
          </button>
        </form>
        )}

        {/* 안내 문구 카드 */}
        <div className="text-xs text-[#475569] bg-white/35 p-3.5 rounded-lg border border-white/70 space-y-1.5 leading-relaxed">
          <div className="flex items-start space-x-1.5">
            <span className="text-[#243B5A] font-bold">•</span>
            <p><strong className="text-[#1F2937] font-semibold">아이디(사번):</strong> 현대 삼호중공업 사번</p>
          </div>
          <div className="flex items-start space-x-1.5">
            <span className="text-[#243B5A] font-bold">•</span>
            <p>아이디가 없는 경우 관리자에게 문의 바랍니다.- 조형수책임</p>
          </div>
        </div>
      </div>

      {/* Corporate Alert Modal */}
      <DialogCard
        open={!!alertMessage}
        title={alertMessage && (alertMessage.includes('로그인 되었습니다') || alertMessage.includes('비밀번호가 안전하게 변경되었습니다')) ? '안내' : '확인 필요'}
        tone={alertMessage && (alertMessage.includes('로그인 되었습니다') || alertMessage.includes('비밀번호가 안전하게 변경되었습니다')) ? 'success' : 'danger'}
        message={alertMessage || ''}
        closeOnBackdrop={false}
        onClose={() => {
          const text = alertMessage || '';
          const isLoginSuccess = text.includes('로그인 되었습니다');
          const isPasswordChanged = text.includes('비밀번호가 안전하게 변경되었습니다');
          setAlertMessage(null);
          if (isPasswordChanged || (isLoginSuccess && !mustChangePassword)) {
            // 알람을 눌러 들어왔다가 로그인한 경우 배 화면으로 돌아갑니다.
            const next = sessionStorage.getItem('afterLogin') || '';
            sessionStorage.removeItem('afterLogin');
            router.replace(SHIP_MONITOR_ENABLED && next.startsWith('/ship-monitor') ? next : '/main');
          }
        }}
      />
    </div>
  );
}