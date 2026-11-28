import { CAMPUSES, type Professor } from "./model";
import type { ClubMetrics, ClubProfessor, StatsResult } from "./stats";

// Invented names and scores for UI/matching tests. Never presented as real RMP data.
export const DEMO_PROFESSORS: Professor[] = [
  { id: "demo-alex", legacyId: 1, firstName: "Alex", lastName: "Chen", schoolId: CAMPUSES.seattle.schoolId, department: "Informatics", rating: 4.6, difficulty: 3.2, wouldTakeAgain: 91, ratingCount: 42 },
  { id: "demo-jordan-a", legacyId: 2, firstName: "Jordan", lastName: "Lee", schoolId: CAMPUSES.seattle.schoolId, department: "Informatics", rating: 4.2, difficulty: 3.7, wouldTakeAgain: 84, ratingCount: 18 },
  { id: "demo-jordan-b", legacyId: 3, firstName: "Jordan", lastName: "Lee", schoolId: CAMPUSES.seattle.schoolId, department: "Computer Science", rating: 4.8, difficulty: 2.8, wouldTakeAgain: 96, ratingCount: 25 },
  { id: "demo-sam", legacyId: 4, firstName: "Sam", lastName: "Rivera", schoolId: CAMPUSES.seattle.schoolId, department: "Computer Science", rating: 4.4, difficulty: 3.6, wouldTakeAgain: 88, ratingCount: 29 },
  { id: "demo-other-campus", legacyId: 5, firstName: "Alex", lastName: "Chen", schoolId: CAMPUSES.bothell.schoolId, department: "Computing", rating: 3.9, difficulty: 4.1, wouldTakeAgain: 72, ratingCount: 11 },
];

// Invented 华大课友 statistics for the local preview. INFO200 has none, like a 404.
const DEMO_STATS: Record<string, { course: ClubMetrics; professors: ClubProfessor[] }> = {
  INFO441: {
    course: { reviewCount: 24, averageGPA: 3.62, workload: 3.8, grading: 2.9, difficulty: 3.4 },
    professors: [
      { name: "Alex Chen", reviewCount: 14, averageGPA: 3.7, workload: 3.6, grading: 2.6, difficulty: 3.2, latestTerm: "2026 Spring" },
      { name: "Jordan Lee", reviewCount: 6, averageGPA: 3.45, workload: 4.2, grading: 3.4, difficulty: 3.9, latestTerm: "2025 Autumn" },
    ],
  },
  CSE142: {
    course: { reviewCount: 41, averageGPA: 3.35, workload: 3.1, grading: 3.0, difficulty: 2.9 },
    professors: [{ name: "Sam Rivera", reviewCount: 9, averageGPA: 3.4, workload: 3.0, grading: null, difficulty: 2.7, latestTerm: "2026 Winter" }],
  },
};

export function demoCourseStats(code: string): StatsResult {
  const stats = DEMO_STATS[code];
  return stats ? { status: "found", stats: { code, ...stats, url: `/demo/course-review.html?course=${encodeURIComponent(code)}` } } : { status: "missing" };
}
