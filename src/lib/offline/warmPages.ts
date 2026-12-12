/**
 * 3.1: the app keeps the code of pages already visited (service worker "app-chunks" cache). A student who downloads
 * something and later opens the app without internet may go to an offline page they have not visited yet, so after a
 * download the code for every page that works offline is fetched once. The same imports as the routes in App.tsx,
 * so these are the same files; later visits read them from the phone. Runs once per app version.
 */
import { isOnline } from '@/lib/connection';
const pages = [
  () => import('@/features/learning/LearnerHome'),
  () => import('@/features/learning/MyLearning'),
  () => import('@/features/learning/CourseHome'),
  () => import('@/features/learning/LessonPlayer'),
  () => import('@/features/learning/Resources'),
  () => import('@/features/assessments/LearnerAssessments'),
  () => import('@/features/assessments/AttemptPage'),
  () => import('@/features/challenges/ChallengePage'),
  () => import('@/features/notes/NotesPage'),
  () => import('@/features/profiles/Settings'),
];
let done = false;
export function warmOfflinePages() {
  if (done || !isOnline()) return;
  done = true;
  // One at a time, after the download itself, so it never competes with it on a slow connection.
  void pages.reduce((p, load) => p.then(() => load().then(() => undefined, () => undefined)), Promise.resolve());
}
