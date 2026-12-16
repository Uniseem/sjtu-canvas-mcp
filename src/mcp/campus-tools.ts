import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  downloadProgramPlan,
  getCourseEquivalences,
  getGraduateSchedule,
  getJwcNoticeDetail,
  getProgramPlans,
  getStudyProgress,
  getTeachingExams,
  getTeachingGpa,
  getTeachingGradeDetails,
  getTeachingGrades,
  getTeachingProgress,
  getTeachingSchedule,
  getTeachingSyllabus,
  getTrainingPlan,
  jcourseAddEnrollment,
  jcourseAnnouncements,
  jcourseConnect,
  jcourseCourseFilters,
  jcourseCreateReview,
  jcourseDeleteEnrollment,
  jcourseDeleteReview,
  jcourseEnrollments,
  jcourseGetCourse,
  jcourseGetReview,
  jcourseGetTeacher,
  jcourseHotCourses,
  jcourseMe,
  jcoursePoints,
  jcourseReviewFilters,
  jcourseReviewTrend,
  jcourseSearchCourses,
  jcourseSearchReviews,
  jcourseSearchTeachers,
  jcourseSetNotification,
  jcourseTeacherFilters,
  jcourseUpdateReview,
  jcourseVoteReview,
  listJwcNotices,
  panDownload,
  panInfo,
  panList,
  panMkdir,
  panUpload,
  searchTeachingOfferings,
  searchTeachingSyllabi,
} from '../core/index.js';

function okJson(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true as const,
    content: [{ type: 'text' as const, text: message }],
  };
}

export function registerCampusTools(server: McpServer): void {
  // ==================== 教学信息服务网 (i.sjtu.edu.cn) ====================
  server.tool(
    'teaching_schedule',
    'Get SJTU undergraduate personal timetable from i.sjtu.edu.cn by term or teaching week (with official dates).',
    {
      semester: z.string().optional().describe('Format YYYY-YYYY-N (1=fall, 2=spring, 3=summer). Defaults to current term.'),
      week: z.number().int().min(1).max(30).optional().describe('Optional teaching week number.'),
    },
    async (args) => {
      try {
        return okJson(await getTeachingSchedule(args));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'teaching_exams',
    'Get published SJTU personal exam schedules (time, campus, room) from i.sjtu.edu.cn.',
    {
      semester: z.string().optional(),
      page: z.number().int().positive().default(1),
    },
    async (args) => {
      try {
        return okJson(await getTeachingExams(args));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'teaching_grades',
    'Get personal course grades from i.sjtu.edu.cn (omit semester for full history). Private data — never share externally.',
    {
      semester: z.string().optional(),
      page: z.number().int().positive().default(1),
    },
    async (args) => {
      try {
        return okJson(await getTeachingGrades(args));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'teaching_grade_details',
    'List graded courses for a term or inspect score breakdown components for a specific courseCode.',
    {
      semester: z.string(),
      courseCode: z.string().optional(),
      className: z.string().optional(),
      page: z.number().int().positive().default(1),
      componentPage: z.number().int().positive().default(1),
    },
    async (args) => {
      try {
        return okJson(await getTeachingGradeDetails(args));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'teaching_gpa',
    'Run SJTU official GPA, academic score (学积分), and cohort-major ranking statistics for an inclusive semester range.',
    {
      startSemester: z.string().describe('Inclusive start semester, e.g. 2024-2025-1'),
      endSemester: z.string().describe('Inclusive end semester, e.g. 2025-2026-2'),
      scope: z.enum(['core', 'all']).optional(),
      detail: z.enum(['counted', 'all']).optional(),
      page: z.number().int().positive().default(1),
    },
    async (args) => {
      try {
        return okJson(await getTeachingGpa(args));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'teaching_study_progress',
    'Query SJTU personal degree progress (修业情况). Omit module to list requirement modules; pass module number for its courses.',
    {
      module: z.number().int().positive().optional(),
    },
    async (args) => {
      try {
        return okJson(await getStudyProgress(args));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'teaching_training_plan',
    'Query SJTU degree training plan (培养计划) courses by entry year (cohort) and major or course.',
    {
      cohort: z.string().describe('4-digit entry year, e.g. 2024'),
      major: z.string().optional(),
      course: z.string().optional(),
      semester: z.string().optional(),
      page: z.number().int().positive().default(1),
    },
    async (args) => {
      try {
        return okJson(await getTrainingPlan(args));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'teaching_program_plans',
    'List official SJTU degree program plans (培养方案) with minimum credits, duration, and downloadable document info.',
    {
      cohort: z.string(),
      major: z.string().optional(),
      page: z.number().int().positive().default(1),
    },
    async (args) => {
      try {
        return okJson(await getProgramPlans(args));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'teaching_download_plan',
    'Download an official PDF/DOCX degree program plan document to local disk.',
    {
      cohort: z.string(),
      programId: z.string(),
      major: z.string().optional(),
      page: z.number().int().positive().default(1),
      destinationDir: z.string().optional(),
    },
    async (args) => {
      try {
        return okJson(await downloadProgramPlan(args));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'teaching_course_equivalences',
    'Look up SJTU course equivalence / substitution rules (课程替代对照) by course name or code.',
    {
      course: z.string(),
      page: z.number().int().positive().default(1),
    },
    async (args) => {
      try {
        return okJson(await getCourseEquivalences(args));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'teaching_offerings',
    'Search SJTU campus-wide course offerings and class sections (全校开课与教学班).',
    {
      semester: z.string().optional(),
      course: z.string().optional(),
      department: z.string().optional(),
      cohort: z.string().optional(),
      className: z.string().optional(),
      generalEducation: z.boolean().optional(),
      page: z.number().int().positive().default(1),
    },
    async (args) => {
      try {
        return okJson(await searchTeachingOfferings(args));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'teaching_syllabi',
    'Search official SJTU course syllabi (课程大纲) by course name or code.',
    {
      semester: z.string().optional(),
      course: z.string(),
      page: z.number().int().positive().default(1),
    },
    async (args) => {
      try {
        return okJson(await searchTeachingSyllabi(args));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'teaching_syllabus_detail',
    'Read full official SJTU syllabus detail (introduction, objectives, assessment, chapters, textbooks) by syllabusId.',
    {
      syllabusId: z.string(),
    },
    async ({ syllabusId }) => {
      try {
        return okJson(await getTeachingSyllabus(syllabusId));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'teaching_progress',
    'Query official teaching progress schedule for a course code.',
    {
      semester: z.string().optional(),
      courseCode: z.string(),
      teacher: z.string().optional(),
      className: z.string().optional(),
      week: z.number().int().min(1).max(30).optional(),
      page: z.number().int().positive().default(1),
    },
    async (args) => {
      try {
        return okJson(await getTeachingProgress(args));
      } catch (e) {
        return errText(e);
      }
    },
  );

  // ==================== 研究生课表 (yjs.sjtu.edu.cn) ====================
  server.tool(
    'graduate_schedule',
    'Get SJTU graduate student personal timetable from yjs.sjtu.edu.cn.',
    {
      semester: z.string().optional(),
    },
    async (args) => {
      try {
        return okJson(await getGraduateSchedule(args));
      } catch (e) {
        return errText(e);
      }
    },
  );

  // ==================== 教务处通知 (jwc.sjtu.edu.cn) ====================
  server.tool(
    'jwc_notices',
    'List public student notices from SJTU Academic Affairs Office (jwc.sjtu.edu.cn). No login required.',
    {
      page: z.number().int().positive().default(1),
      limit: z.number().int().positive().optional(),
    },
    async (args) => {
      try {
        return okJson(await listJwcNotices(args));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'jwc_notice_detail',
    'Read a single JWC notice body (Markdown) and list its attachment URLs.',
    {
      url: z.string().url(),
    },
    async ({ url }) => {
      try {
        return okJson(await getJwcNoticeDetail(url));
      } catch (e) {
        return errText(e);
      }
    },
  );

  // ==================== 交大云盘 (pan.sjtu.edu.cn) ====================
  server.tool(
    'pan_list',
    'List files and directories in personal SJTU Pan (pan.sjtu.edu.cn).',
    {
      remotePath: z.string().default(''),
    },
    async ({ remotePath }) => {
      try {
        return okJson(await panList(remotePath));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'pan_info',
    'Get metadata for a file or directory in personal SJTU Pan.',
    {
      remotePath: z.string(),
    },
    async ({ remotePath }) => {
      try {
        return okJson({ path: remotePath, info: await panInfo(remotePath) });
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'pan_download',
    'Download a file from personal SJTU Pan to local disk.',
    {
      remotePath: z.string(),
      destinationPath: z.string().optional(),
    },
    async ({ remotePath, destinationPath }) => {
      try {
        return okJson(await panDownload(remotePath, destinationPath));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'pan_mkdir',
    'Create a directory in personal SJTU Pan (requires mandatory human confirmation).',
    {
      remotePath: z.string(),
      confirmToken: z.string().optional(),
    },
    async ({ remotePath, confirmToken }) => {
      try {
        return okJson(await panMkdir(remotePath, confirmToken));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'pan_upload',
    'Upload a local file to personal SJTU Pan with SHA-256 verification (requires mandatory human confirmation).',
    {
      localFilePath: z.string(),
      remotePath: z.string(),
      overwrite: z.boolean().optional(),
      confirmToken: z.string().optional(),
    },
    async ({ localFilePath, remotePath, overwrite, confirmToken }) => {
      try {
        return okJson(await panUpload(localFilePath, remotePath, { overwrite, confirmToken }));
      } catch (e) {
        return errText(e);
      }
    },
  );

  // ==================== 选课社区 (course.sjtu.plus) ====================
  server.tool(
    'jcourse_connect',
    'Verify and save a jCourse (course.sjtu.plus) API Key.',
    { apiKey: z.string().min(1) },
    async ({ apiKey }) => {
      try {
        return okJson({ ok: true, user: await jcourseConnect(apiKey) });
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'jcourse_me',
    'Verify current jCourse (course.sjtu.plus) account.',
    {},
    async () => {
      try {
        return okJson(await jcourseMe());
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'jcourse_courses',
    'Search courses on jCourse (course.sjtu.plus), or list followed/ignored courses.',
    {
      q: z.string().optional(),
      teacherId: z.number().int().positive().optional(),
      list: z.enum(['followed', 'ignored']).optional(),
      department: z.string().optional(),
      language: z.string().optional(),
      categories: z.array(z.string()).optional(),
      targetYears: z.array(z.string()).optional(),
      credit: z.number().nonnegative().optional(),
      hasReview: z.boolean().optional(),
      orderBy: z.enum(['rating_score', 'rating_count', 'rating_avg']).optional(),
      ascend: z.boolean().optional(),
      page: z.number().int().positive().optional(),
      pageSize: z.number().int().positive().max(100).optional(),
    },
    async (args) => {
      try {
        return okJson(await jcourseSearchCourses(args));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'jcourse_course_detail',
    'Get course detail, ratings, teachers, trend, and review filters from jCourse.',
    {
      courseId: z.number().int().positive(),
      includeTrend: z.boolean().optional(),
    },
    async ({ courseId, includeTrend }) => {
      try {
        const course = await jcourseGetCourse(courseId);
        if (!includeTrend) return okJson(course);
        const [trend, reviewFilters] = await Promise.all([
          jcourseReviewTrend(courseId),
          jcourseReviewFilters(courseId),
        ]);
        return okJson({ course, trend, reviewFilters });
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'jcourse_hot_courses',
    'List trending courses on jCourse.',
    {
      period: z.enum(['week', 'month']).optional(),
      limit: z.number().int().positive().optional(),
    },
    async (args) => {
      try {
        return okJson(await jcourseHotCourses(args));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'jcourse_teachers',
    'Search teachers on jCourse or fetch a specific teacher by teacherId.',
    {
      teacherId: z.number().int().positive().optional(),
      q: z.string().optional(),
      department: z.string().optional(),
      title: z.string().optional(),
      page: z.number().int().positive().optional(),
      pageSize: z.number().int().positive().max(100).optional(),
    },
    async ({ teacherId, ...rest }) => {
      try {
        if (teacherId) return okJson(await jcourseGetTeacher(teacherId));
        return okJson(await jcourseSearchTeachers(rest));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'jcourse_filters',
    'Get available course or teacher filters on jCourse.',
    { kind: z.enum(['course', 'teacher']).default('course') },
    async ({ kind }) => {
      try {
        return okJson(kind === 'teacher' ? await jcourseTeacherFilters() : await jcourseCourseFilters());
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'jcourse_reviews',
    'Search reviews on jCourse (globally, for a course, mine, or followed) or read a single review by reviewId.',
    {
      reviewId: z.number().int().positive().optional(),
      courseId: z.number().int().positive().optional(),
      list: z.enum(['mine', 'followed']).optional(),
      q: z.string().optional(),
      semester: z.string().optional(),
      rating: z.number().int().min(1).max(5).optional(),
      orderBy: z.enum(['like_count', 'created_at', 'updated_at']).optional(),
      ascend: z.boolean().optional(),
      page: z.number().int().positive().optional(),
      pageSize: z.number().int().positive().max(100).optional(),
    },
    async ({ reviewId, ...rest }) => {
      try {
        if (reviewId) return okJson(await jcourseGetReview(reviewId));
        return okJson(await jcourseSearchReviews(rest));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    'jcourse_user_data',
    'Get personal jCourse enrollments, points, or active announcements.',
    {
      kind: z.enum(['enrollments', 'points', 'announcements']),
      page: z.number().int().positive().optional(),
      pageSize: z.number().int().positive().max(100).optional(),
    },
    async ({ kind, page, pageSize }) => {
      try {
        if (kind === 'enrollments') return okJson(await jcourseEnrollments());
        if (kind === 'points') return okJson(await jcoursePoints({ page, pageSize }));
        return okJson(await jcourseAnnouncements());
      } catch (e) {
        return errText(e);
      }
    },
  );

  // jCourse 写操作（均受人工确认守卫保护）
  server.tool(
    'jcourse_write',
    'Perform a write action on jCourse (set_notification, create_review, update_review, delete_review, vote, add_enrollment, delete_enrollment). Requires mandatory human confirmation.',
    {
      action: z.enum([
        'set_notification',
        'create_review',
        'update_review',
        'delete_review',
        'vote',
        'add_enrollment',
        'delete_enrollment',
      ]),
      courseId: z.number().int().positive().optional(),
      reviewId: z.number().int().positive().optional(),
      enrollmentId: z.number().int().positive().optional(),
      level: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
      rating: z.number().int().min(1).max(5).optional(),
      content: z.string().optional(),
      score: z.string().optional(),
      semester: z.string().optional(),
      voteType: z.union([z.literal(-1), z.literal(0), z.literal(1)]).optional(),
      confirmToken: z.string().optional(),
    },
    async (args) => {
      try {
        switch (args.action) {
          case 'set_notification':
            if (!args.courseId || args.level === undefined) {
              throw new Error('set_notification 需要 courseId 和 level (0|1|2)');
            }
            return okJson(await jcourseSetNotification(args.courseId, args.level, args.confirmToken));
          case 'create_review':
            if (!args.courseId || !args.rating || !args.content) {
              throw new Error('create_review 需要 courseId, rating (1-5), content');
            }
            return okJson(
              await jcourseCreateReview(
                {
                  courseId: args.courseId,
                  rating: args.rating,
                  content: args.content,
                  score: args.score,
                  semester: args.semester,
                },
                args.confirmToken,
              ),
            );
          case 'update_review':
            if (!args.reviewId || !args.rating || !args.content) {
              throw new Error('update_review 需要 reviewId, rating (1-5), content');
            }
            return okJson(
              await jcourseUpdateReview(
                {
                  reviewId: args.reviewId,
                  rating: args.rating,
                  content: args.content,
                  score: args.score,
                  semester: args.semester,
                },
                args.confirmToken,
              ),
            );
          case 'delete_review':
            if (!args.reviewId) throw new Error('delete_review 需要 reviewId');
            return okJson(await jcourseDeleteReview(args.reviewId, args.confirmToken));
          case 'vote':
            if (!args.reviewId || args.voteType === undefined) {
              throw new Error('vote 需要 reviewId 和 voteType (-1|0|1)');
            }
            return okJson(await jcourseVoteReview(args.reviewId, args.voteType, args.confirmToken));
          case 'add_enrollment':
            if (!args.courseId || !args.semester) {
              throw new Error('add_enrollment 需要 courseId 和 semester');
            }
            return okJson(await jcourseAddEnrollment(args.courseId, args.semester, args.confirmToken));
          case 'delete_enrollment':
            if (!args.enrollmentId) throw new Error('delete_enrollment 需要 enrollmentId');
            return okJson(await jcourseDeleteEnrollment(args.enrollmentId, args.confirmToken));
        }
      } catch (e) {
        return errText(e);
      }
    },
  );
}
