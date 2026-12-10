import { useState } from 'react';
import { apiFetch, parseApiResponse, setAuthToken } from '../utils/api';

const SignIn = ({ onNavigate, onLoginSuccess }) => {
  const [matricNo, setMatricNo] = useState('');
  const [email, setEmail] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');

  // ─── Direct login: verify matric number + email in database ──
  const handleCredentialsSubmit = async (e) => {
    e.preventDefault();
    const cleanMatric = matricNo.trim();
    const cleanEmail = email.trim();
    if (!cleanMatric || !cleanEmail) return;

    setIsLoading(true);
    setError('');

    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        retryOnWake: true,
        body: JSON.stringify({ matricNo: cleanMatric, email: cleanEmail }),
      });

      const { data, errorMessage } = await parseApiResponse(res);

      if (!res.ok) {
        setError(errorMessage || 'Unable to sign in. Please check your details and try again.');
        return;
      }

      if (data?.token) {
        setAuthToken('student', data.token);
      }

      if (onLoginSuccess && data?.student) {
        onLoginSuccess(data.student);
      }
    } catch (err) {
      setError(
        err?.name === 'AbortError'
          ? 'The server took too long to respond. Please try again.'
          : 'Unable to reach the server. Please check your connection and try again.'
      );
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col voter-gradient text-on-surface">
      {/* Header */}
      <header className="w-full top-0 sticky bg-surface-container-lowest shadow-sm border-b border-outline-variant z-50">
        <div className="flex justify-between items-center px-4 md:px-margin-mobile lg:px-md h-16 w-full max-w-container-max mx-auto">
          <button
            onClick={() => onNavigate('landing')}
            className="flex items-center gap-2 hover:opacity-85 transition-opacity"
          >
            <span className="text-headline-md font-bold text-primary">e-vote</span>
          </button>
          <div className="hidden md:flex items-center gap-2 px-3 py-1 bg-surface-container rounded-full">
            <span className="material-symbols-outlined text-secondary text-sm" style={{ fontVariationSettings: '"FILL" 1' }}>
              verified_user
            </span>
            <span className="text-label-sm text-on-surface-variant font-medium">Secure Session</span>
          </div>
        </div>
      </header>

      {/* Main */}
      <main className="flex-grow flex items-center justify-center p-4">
        <div className="w-full max-w-[440px] animate-in fade-in slide-in-from-bottom-4 duration-700">
          <div className="bg-white rounded-xl shadow-lg border border-outline-variant overflow-hidden">

            <div className="p-8 pb-6 border-b border-outline-variant bg-surface-container-lowest">
              <div className="w-12 h-12 bg-primary-container text-on-primary-container rounded-lg flex items-center justify-center mb-4 border border-outline-variant/50 shadow-sm">
                <span className="material-symbols-outlined text-2xl" style={{ fontVariationSettings: '"FILL" 1' }}>how_to_reg</span>
              </div>
              <h1 className="text-headline-md font-bold text-on-surface mb-2">University Voter Portal</h1>
              <p className="text-body-md text-on-surface-variant">
                Enter your matric number and your institution registered email (the email used to register for admission) to sign in and vote.
              </p>
            </div>

            <form onSubmit={handleCredentialsSubmit} className="p-8 pt-6">
              <div className="space-y-6">

                {/* Error message */}
                {error && (
                  <div className="flex items-start gap-2 p-3 bg-error-container rounded-lg">
                    <span className="material-symbols-outlined text-error text-sm mt-0.5">error</span>
                    <span className="text-body-sm text-on-error-container">{error}</span>
                  </div>
                )}

                {/* Matric Number */}
                <div>
                  <label htmlFor="matricNo" className="block text-label-md font-bold text-on-surface mb-2">
                    Matric Number
                  </label>
                  <div className="relative flex items-center rounded-lg border border-outline transition-all duration-200 focus-within:border-primary focus-within:ring-1 focus-within:ring-primary">
                    <span className="material-symbols-outlined absolute left-3 text-outline">badge</span>
                    <input
                      id="matricNo"
                      type="text"
                      placeholder="e.g. CSC/2021/001"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      required
                      value={matricNo}
                      onChange={(e) => setMatricNo(e.target.value)}
                      className="w-full pl-10 pr-4 py-3 bg-transparent border-none focus:outline-none focus:ring-0 text-[16px] md:text-body-md rounded-lg"
                    />
                  </div>
                </div>

                {/* Email */}
                <div>
                  <label htmlFor="email" className="block text-label-md font-bold text-on-surface mb-2">
                    Institution Registered Email
                  </label>
                  <div className="relative flex items-center rounded-lg border border-outline transition-all duration-200 focus-within:border-primary focus-within:ring-1 focus-within:ring-primary">
                    <span className="material-symbols-outlined absolute left-3 text-outline">mail</span>
                    <input
                      id="email"
                      type="email"
                      placeholder="Enter your institution registered email"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="w-full pl-10 pr-4 py-3 bg-transparent border-none focus:outline-none focus:ring-0 text-[16px] md:text-body-md rounded-lg"
                    />
                  </div>
                  <p className="text-label-sm text-on-surface-variant mt-1">
                    This must match the email you used to register for admission.
                  </p>
                </div>

                {/* Submit */}
                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full h-12 bg-primary text-on-primary font-semibold text-label-md rounded-lg flex items-center justify-center gap-2 hover:opacity-90 active:scale-[0.98] transition-all shadow-md disabled:opacity-70 disabled:cursor-not-allowed"
                >
                  {isLoading ? 'Signing in...' : 'Sign In to Vote'}
                  {!isLoading && <span className="material-symbols-outlined text-sm">arrow_forward</span>}
                </button>
              </div>
            </form>
          </div>

          {/* Footer badges */}
          <div className="mt-6 flex items-center justify-center gap-4 text-on-surface-variant opacity-70">
            <div className="flex items-center gap-1">
              <span className="material-symbols-outlined text-sm" style={{ fontVariationSettings: '"FILL" 1' }}>gpp_good</span>
              <span className="text-[11px] font-bold tracking-wider uppercase">End-to-End Encrypted</span>
            </div>
            <div className="h-1 w-1 bg-outline rounded-full"></div>
            <div className="flex items-center gap-1">
              <span className="material-symbols-outlined text-sm">public</span>
              <span className="text-[11px] font-bold tracking-wider uppercase">Public Audit Ready</span>
            </div>
          </div>
        </div>
      </main>

      {/* Footer */}
      <footer className="w-full py-base mt-auto bg-surface-dim border-t border-outline-variant">
        <div className="max-w-container-max mx-auto px-4 md:px-md flex flex-col md:flex-row justify-between items-center space-y-2 md:space-y-0 h-12">
          <span className="text-label-sm text-on-surface-variant">© 2024 e-vote. Secure Digital University Infrastructure.</span>
          <div className="flex gap-4">
            <a className="text-label-sm text-on-surface-variant hover:text-primary transition-colors" href="#">Security Protocol</a>
            <a className="text-label-sm text-on-surface-variant hover:text-primary transition-colors" href="#">Privacy Policy</a>
          </div>
        </div>
      </footer>
    </div>
  );
};

export default SignIn;