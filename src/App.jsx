import { useState, useEffect, Component } from 'react';
import { apiFetch, clearAuthToken } from './utils/api';
import Header from './components/Header';
import Hero from './components/Hero';
import HowItWorks from './components/HowItWorks';
import SecurityFeatures from './components/SecurityFeatures';
import CTASection from './components/CTASection';
import Footer from './components/Footer';
import SignIn from './components/SignIn';
import Dashboard from './components/dashboard/Dashboard';
import CandidateProfile from './components/dashboard/CandidateProfile';
import ActiveElections from './components/dashboard/ActiveElections';
import Ballot from './components/dashboard/Ballot';
import VoteReview from './components/dashboard/VoteReview';
import VoteSubmitted from './components/dashboard/VoteSubmitted';
import PastElections from './components/dashboard/PastElections';
import PastElectionResults from './components/dashboard/PastElectionResults';
import HelpCenter from './components/dashboard/HelpCenter';
import LiveResults from './components/dashboard/LiveResults';
import CandidatesList from './components/dashboard/CandidatesList';
import NotFound from './components/dashboard/NotFound';
import CommissionerDashboard from './components/commissioner/CommissionerDashboard';
import CommissionerLogin from './components/commissioner/CommissionerLogin';

const safeGetStorage = (key, fallback = null) => {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
};

const safeParseStorage = (key, fallback = null) => {
  try {
    const saved = localStorage.getItem(key);
    if (!saved) return fallback;
    const parsed = JSON.parse(saved);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
};

const safeSetStorage = (key, value) => {
  try {
    localStorage.setItem(key, value);
  } catch (err) {
    console.warn(`Failed to save "${key}" to localStorage:`, err);
  }
};

const safeRemoveStorage = (key) => {
  try {
    localStorage.removeItem(key);
  } catch (err) {
    console.warn(`Failed to remove "${key}" from localStorage:`, err);
  }
};

// Strip large base64 candidate photos before persisting to localStorage (~5MB quota limit)
const sanitizeElectionForStorage = (election) => {
  if (!election || typeof election !== 'object') return null;
  const { candidates, ...meta } = election;
  return meta;
};

const sanitizeCandidateForStorage = (candidate) => {
  if (!candidate || typeof candidate !== 'object') return null;
  const copy = { ...candidate };
  if (typeof copy.photo === 'string' && (copy.photo.startsWith('data:') || copy.photo.length > 2048)) {
    delete copy.photo;
  }
  if (typeof copy.photoUrl === 'string' && (copy.photoUrl.startsWith('data:') || copy.photoUrl.length > 2048)) {
    delete copy.photoUrl;
  }
  return copy;
};

const sanitizeSelectionsForStorage = (selections) => {
  if (!selections || typeof selections !== 'object') return {};
  const clean = {};
  for (const [position, cand] of Object.entries(selections)) {
    if (cand && typeof cand === 'object') {
      clean[position] = {
        id: cand.id,
        name: cand.name || cand.fullName || 'Unknown Candidate',
        party: cand.party || cand.studentId || 'N/A',
        position: cand.position || position,
      };
    } else if (cand !== undefined) {
      clean[position] = cand;
    }
  }
  return clean;
};

class AppErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, info) {
    console.error('Application render error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-background text-on-background flex flex-col items-center justify-center p-6 text-center">
          <span className="material-symbols-outlined text-[64px] text-error mb-4">error</span>
          <h1 className="text-headline-md font-bold mb-2">Something went wrong</h1>
          <p className="text-body-md text-on-surface-variant mb-6 max-w-md">
            An unexpected display error occurred. Click below to return to the dashboard.
          </p>
          <button
            onClick={() => {
              this.setState({ hasError: false });
              this.props.onRecover?.();
            }}
            className="px-6 py-2.5 bg-primary text-on-primary rounded-xl font-semibold hover:opacity-90 transition-opacity"
          >
            Return to Dashboard
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

function App() {
  const getInitialPage = () => {
    if (window.location.pathname === '/commissioner') {
      return safeGetStorage('admin') ? 'commissioner' : 'commissioner-login';
    }
    return safeGetStorage('currentPage') || 'landing';
  };

  const [currentPage, setCurrentPage] = useState(getInitialPage);
  const [user, setUser] = useState(() => {
    const saved = safeGetStorage('user');
    if (!saved) return null;
    try {
      return JSON.parse(saved);
    } catch {
      return saved;
    }
  });
  const [adminUser, setAdminUser] = useState(() => safeGetStorage('admin') || null);
  const [selectedElection, setSelectedElection] = useState(() => safeParseStorage('selectedElection', null));
  const [selectedCandidateProfile, setSelectedCandidateProfile] = useState(() => safeParseStorage('selectedCandidateProfile', null));
  const [previousPage, setPreviousPage] = useState(() => safeGetStorage('previousPage', null));
  const [selections, setSelections] = useState(() => {
    const parsed = safeParseStorage('selections', {});
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  });

  useEffect(() => { 
    if (currentPage !== 'commissioner' && currentPage !== 'commissioner-login') {
      safeSetStorage('currentPage', currentPage); 
    }
  }, [currentPage]);

  useEffect(() => { 
    if (user) {
      safeSetStorage('user', typeof user === 'object' ? JSON.stringify(user) : user); 
    } else {
      safeRemoveStorage('user');
    }
  }, [user]);

  useEffect(() => { 
    if (adminUser) safeSetStorage('admin', adminUser); 
    else safeRemoveStorage('admin');
  }, [adminUser]);

  useEffect(() => {
    if (selectedElection) safeSetStorage('selectedElection', JSON.stringify(sanitizeElectionForStorage(selectedElection)));
    else safeRemoveStorage('selectedElection');
  }, [selectedElection]);

  useEffect(() => {
    if (selectedCandidateProfile) safeSetStorage('selectedCandidateProfile', JSON.stringify(sanitizeCandidateForStorage(selectedCandidateProfile)));
    else safeRemoveStorage('selectedCandidateProfile');
  }, [selectedCandidateProfile]);

  useEffect(() => {
    safeSetStorage('selections', JSON.stringify(sanitizeSelectionsForStorage(selections)));
  }, [selections]);

  // Inactivity timeout: 20 minutes (20 * 60 * 1000 ms)
  useEffect(() => {
    if (!user && !adminUser) return;

    let timeoutId;

    const resetTimer = () => {
      if (timeoutId) clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        alert('You have been logged out due to 20 minutes of inactivity.');
        handleLogout();
      }, 20 * 60 * 1000); // 20 minutes
    };

    // Track user activity events
    const events = ['mousedown', 'mousemove', 'keypress', 'scroll', 'touchstart', 'click'];
    const addListeners = () => {
      events.forEach(event => {
        window.addEventListener(event, resetTimer);
      });
    };

    const removeListeners = () => {
      events.forEach(event => {
        window.removeEventListener(event, resetTimer);
      });
    };

    addListeners();
    resetTimer();

    return () => {
      if (timeoutId) clearTimeout(timeoutId);
      removeListeners();
    };
  }, [user, adminUser]);

  useEffect(() => {
    const checkSession = async () => {
      if (!user && !adminUser) return;
      const isCommissionerView = currentPage === 'commissioner' || currentPage === 'commissioner-login';

      try {
        if (isCommissionerView && adminUser) {
          const r = await apiFetch('/api/auth/me?scope=admin', { scope: 'admin' });
          if (r.status === 401) {
            safeRemoveStorage('admin');
            clearAuthToken('admin');
            setAdminUser(null);
            setCurrentPage('commissioner-login');
            window.history.pushState({}, '', '/commissioner');
          }
          return;
        }

        if (!isCommissionerView && user) {
          const r = await apiFetch('/api/auth/me?scope=student', { scope: 'student' });
          if (r.status === 401) {
            safeRemoveStorage('user');
            clearAuthToken('student');
            setUser(null);
            setCurrentPage('landing');
            window.history.pushState({}, '', '/');
          }
        }
      } catch (err) {
        console.error('Session check failed:', err);
      }
    };
    checkSession();
    const interval = setInterval(checkSession, 60000); // Check session every minute
    return () => clearInterval(interval);
  }, [user, adminUser, currentPage]);

  useEffect(() => {
    const handlePopState = () => {
      setCurrentPage(getInitialPage());
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const handleNavigate = (page) => {
    let targetPage = page;
    
    if (targetPage === 'logout') {
      handleLogout();
      return;
    }
    
    // Auth check for commissioner route
    if (targetPage === 'admin' || targetPage === 'commissioner') {
      targetPage = adminUser ? 'commissioner' : 'commissioner-login';
    }
    
    // Update URL depending on route
    if (targetPage === 'commissioner' || targetPage === 'commissioner-login') {
      window.history.pushState({}, '', '/commissioner');
    } else {
      window.history.pushState({}, '', '/');
    }
    
    if (currentPage !== targetPage) {
      setPreviousPage(currentPage);
      safeSetStorage('previousPage', currentPage);
    }
    setCurrentPage(targetPage);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleLoginSuccess = (username, role = 'student') => {
    if (role === 'admin') {
      // Set both state and localStorage synchronously before navigating.
      // Do NOT call handleNavigate here — it reads the stale adminUser closure
      // value (still null) and would route to commissioner-login instead.
      safeSetStorage('admin', username);
      setAdminUser(username);
      window.history.pushState({}, '', '/commissioner');
      setCurrentPage('commissioner');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      safeSetStorage('user', typeof username === 'object' ? JSON.stringify(username) : username);
      setUser(username);
      setSelectedElection(null);
      setSelectedCandidateProfile(null);
      setSelections({});
      window.history.pushState({}, '', '/');
      setCurrentPage('dashboard');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleLogout = async () => {
    safeRemoveStorage('admin');
    safeRemoveStorage('user');
    safeRemoveStorage('currentPage');
    safeRemoveStorage('previousPage');
    safeRemoveStorage('selectedElection');
    safeRemoveStorage('selectedCandidateProfile');
    safeRemoveStorage('selections');
    clearAuthToken('all');

    try {
      await apiFetch('/api/auth/admin-logout', {
        method: 'POST',
      });
    } catch (_) {}

    setUser(null);
    setAdminUser(null);
    setSelectedElection(null);
    setSelectedCandidateProfile(null);
    setSelections({});

    window.history.pushState({}, '', '/');
    setCurrentPage('landing');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSelectCandidate = (position, candidate) => {
    setSelections(prev => ({ ...prev, [position]: candidate }));
  };

  const handleResetBallot = () => {
    setSelections({});
  };

  const renderPage = () => {
    if (currentPage === 'signin') {
      return <SignIn onNavigate={handleNavigate} onLoginSuccess={handleLoginSuccess} />;
    }

    if (currentPage === 'dashboard') {
      return (
        <Dashboard 
          user={user} 
          onNavigate={handleNavigate} 
          onLogout={handleLogout} 
          onSelectElection={setSelectedElection}
        />
      );
    }

    if (currentPage === 'candidate') {
      return (
        <CandidateProfile 
          user={user} 
          onNavigate={handleNavigate} 
          candidate={selectedCandidateProfile}
          election={selectedElection}
          previousPage={previousPage}
        />
      );
    }

    if (currentPage === 'candidates-list') {
      return (
        <CandidatesList 
          user={user} 
          onNavigate={handleNavigate} 
          election={selectedElection}
          onSelectElection={setSelectedElection}
          onSelectCandidateProfile={setSelectedCandidateProfile}
        />
      );
    }

    if (currentPage === 'active-elections') {
      return <ActiveElections user={user} onNavigate={handleNavigate} onSelectElection={setSelectedElection} />;
    }

    if (currentPage === 'ballot') {
      return (
        <Ballot 
          user={user} 
          election={selectedElection}
          selections={selections}
          onNavigate={handleNavigate} 
          onSelectElection={setSelectedElection}
          onSelectCandidate={handleSelectCandidate} 
          onSelectCandidateProfile={setSelectedCandidateProfile}
        />
      );
    }

    if (currentPage === 'vote-review') {
      return (
        <VoteReview 
          user={user} 
          election={selectedElection}
          selections={selections} 
          onNavigate={handleNavigate}
          onSelectElection={setSelectedElection}
          onSubmitBallot={() => handleNavigate('vote-submitted')} 
        />
      );
    }

    if (currentPage === 'vote-submitted') {
      return (
        <VoteSubmitted 
          user={user} 
          selections={selections} 
          onNavigate={handleNavigate} 
          onResetBallot={handleResetBallot} 
        />
      );
    }

    if (currentPage === 'past-elections') {
      return <PastElections user={user} onNavigate={handleNavigate} onSelectElection={setSelectedElection} />;
    }

    if (currentPage === 'past-election-results') {
      return <PastElectionResults user={user} onNavigate={handleNavigate} election={selectedElection} />;
    }

    if (currentPage === 'help-center') {
      return <HelpCenter user={user} onNavigate={handleNavigate} />;
    }

    if (currentPage === 'live-results') {
      return <LiveResults user={user} onNavigate={handleNavigate} />;
    }

    if (currentPage === 'landing') {
      return (
        <div className="bg-background text-on-background selection:bg-primary-fixed-dim selection:text-on-primary-fixed min-h-screen flex flex-col">
          <Header onNavigate={handleNavigate} user={user} />
          
          {user && (
            <div className="bg-secondary-container text-on-secondary-container py-2 text-center text-label-sm font-semibold flex items-center justify-center gap-2">
              <span className="material-symbols-outlined text-sm">check_circle</span>
              Secure Session Active: Signed in as {user?.fullName || user}
              <button 
                onClick={handleLogout}
                className="underline ml-4 hover:opacity-80 transition-opacity"
              >
                Sign Out
              </button>
            </div>
          )}

          <main className="flex-grow pb-16 md:pb-0">
            <Hero onNavigate={handleNavigate} />
            <HowItWorks />
            <SecurityFeatures />
            <CTASection onNavigate={handleNavigate} />
          </main>
          
          <Footer />
        </div>
      );
    }

    if (currentPage === 'commissioner-login') {
      return <CommissionerLogin onNavigate={handleNavigate} onLoginSuccess={handleLoginSuccess} />;
    }

    if (currentPage === 'commissioner') {
      return <CommissionerDashboard onNavigate={handleNavigate} />;
    }

    // Catch-all 404 handler
    return <NotFound onNavigate={handleNavigate} />;
  };

  return (
    <AppErrorBoundary onRecover={() => handleNavigate(user ? 'dashboard' : 'landing')}>
      {renderPage()}
    </AppErrorBoundary>
  );
}

export default App;
