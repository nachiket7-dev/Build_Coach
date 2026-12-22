import { LazyMotion, MotionConfig, domMax } from 'motion/react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { InstrumentBootPreloader, markCoachBooted, shouldShowCoachBoot } from './boot-loader';
import { InstrumentRouteLoader, Shell } from './components';

const LandingPage = lazy(() => import('./pages-landing').then((m) => ({ default: m.LandingPage })));
const NewProjectPage = lazy(() => import('./pages-home').then((m) => ({ default: m.NewProjectPage })));
const PrivacyPage = lazy(() => import('./pages-home').then((m) => ({ default: m.PrivacyPage })));
const NotFoundPage = lazy(() => import('./pages-home').then((m) => ({ default: m.NotFoundPage })));
const GradePage = lazy(() => import('./pages-grade').then((m) => ({ default: m.GradePage })));
const ProjectPage = lazy(() => import('./pages-project').then((m) => ({ default: m.ProjectPage })));
const TaskPage = lazy(() => import('./pages-task').then((m) => ({ default: m.TaskPage })));
const ReportPage = lazy(() => import('./pages-report').then((m) => ({ default: m.ReportPage })));

export function App() {
  const { pathname, search } = useLocation();
  const [entering, setEntering] = useState(() => shouldShowCoachBoot(pathname, search));
  const contentRef = useRef<HTMLDivElement>(null);

  const finishEntrance = useCallback(() => {
    markCoachBooted();
    setEntering(false);
  }, []);

  useEffect(() => {
    if (entering && !shouldShowCoachBoot(pathname, search, false)) {
      finishEntrance();
    }
  }, [entering, pathname, search, finishEntrance]);

  useEffect(() => {
    if (contentRef.current) {
      contentRef.current.inert = entering;
    }
  }, [entering]);

  return (
    <LazyMotion features={domMax}>
      <MotionConfig reducedMotion="user">
        {entering && <InstrumentBootPreloader onComplete={finishEntrance} />}
        <div ref={contentRef} aria-hidden={entering || undefined}>
          <Shell>
            <Suspense fallback={<InstrumentRouteLoader label="CALIBRATING INSTRUMENT MODULE…" />}>
              <Routes>
                <Route path="/" element={<LandingPage />} />
                <Route path="/new" element={<NewProjectPage />} />
                <Route path="/grade" element={<GradePage />} />
                <Route path="/p/:projectId" element={<ProjectPage />} />
                <Route path="/p/:projectId/tasks/:taskId" element={<TaskPage />} />
                <Route path="/p/:projectId/attempts/:attemptId" element={<ReportPage />} />
                <Route path="/privacy" element={<PrivacyPage />} />
                <Route path="*" element={<NotFoundPage />} />
              </Routes>
            </Suspense>
          </Shell>
        </div>
      </MotionConfig>
    </LazyMotion>
  );
}
