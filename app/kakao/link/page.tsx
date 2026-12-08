
'use client';

import { useState } from 'react';

export default function KakaoLinkPage() {
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);

  const issueCode = async () => {
    setLoading(true);
    setCode('');
    setMessage('');

    try {
      const response = await fetch('/api/kakao/link-code', {
        method: 'POST',
        credentials: 'include',
      });

      const result = await response.json();

      if (!response.ok) {
        setMessage(result.error || '연결 코드 발급에 실패했습니다.');
        return;
      }

      setCode(result.code);
      setMessage('연결 코드가 발급되었습니다. 5분 이내에 사용해 주세요.');
    } catch {
      setMessage('서버 연결에 실패했습니다. 다시 시도해 주세요.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="min-h-screen bg-slate-50 flex items-center justify-center p-5">
      <section className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-sm p-6">
        <h1 className="text-xl font-bold text-slate-800">
          카카오 계정 연결
        </h1>

        <p className="mt-3 text-sm text-slate-600 leading-6">
          통합현장관리 로그인 계정과 카카오톡 계정을 연결하기 위한
          일회용 인증 코드를 발급합니다.
        </p>

        <button
          type="button"
          onClick={issueCode}
          disabled={loading}
          className="mt-6 w-full rounded-xl bg-slate-800 text-white py-3 font-semibold disabled:opacity-50"
        >
          {loading ? '발급 중...' : '연결 코드 발급'}
        </button>

        {code && (
          <div className="mt-6 rounded-xl bg-slate-100 p-5 text-center">
            <p className="text-sm text-slate-600">일회용 연결 코드</p>
            <p className="mt-2 text-3xl font-bold tracking-[0.3em] text-slate-900">
              {code}
            </p>
          </div>
        )}

        {message && (
          <p className="mt-4 text-sm text-center text-slate-700">
            {message}
          </p>
        )}

        <p className="mt-5 text-xs text-slate-400 text-center">
          연결 코드는 5분 후 만료되며 한 번만 사용할 수 있습니다.
        </p>
      </section>
    </main>
  );
}
