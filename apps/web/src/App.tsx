import { LazyMotion, MotionConfig, domMax } from 'motion/react';
import { lazy, Suspense } from 'react';
import { Route, Routes } from 'react-router-dom';
import { Shell, Skeleton } from './components';

const LandingPage = lazy(() => import('./pages-landing').then((m) => ({ default: m.LandingPage })));
const NewProjectPage = lazy(() => import('./pages-home').then((m) => ({ default: m.NewProjectPage })));
const PrivacyPage = lazy(() => import('./pages-home').then((m) => ({ default: m.PrivacyPage })));
const NotFoundPage = lazy(() => import('./pages-home').then((m) => ({ default: m.NotFoundPage })));
const GradePage = lazy(() => import('./pages-grade').then((m) => ({ default: m.GradePage })));
const ProjectPage = lazy(() => import('./pages-project').then((m) => ({ default: m.ProjectPage })));
const TaskPage = lazy(() => import('./pages-task').then((m) => ({ default: m.TaskPage })));
const ReportPage = lazy(() => import('./pages-report').then((m) => ({ default: m.ReportPage })));

export function App() {
  return (
    <LazyMotion features={domMax}>
      <MotionConfig reducedMotion="user">
        <Shell>
          <Suspense fallback={<Skeleton rows={6} />}>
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
      </MotionConfig>
    </LazyMotion>
  );
}
