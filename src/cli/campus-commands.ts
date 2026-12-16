import type { Command } from 'commander';
import {
  clearJcourseKey,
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

function print(data: unknown): void {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

function intArg(val: string, name: string): number {
  const n = Number(val);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${name} 必须是正整数，收到：${val}`);
  }
  return n;
}

export function registerCampusCommands(program: Command): void {
  // ==================== 教学信息服务网 (i.sjtu.edu.cn) ====================
  const teaching = program
    .command('teaching')
    .alias('i')
    .description('教学信息服务网 (i.sjtu.edu.cn)：课表、考试、成绩/GPA/排名、修业进度、培养计划、全校开课与大纲');

  teaching
    .command('schedule')
    .description('查询本科生个人课表（可按学期或指定教学周）')
    .option('-s, --semester <YYYY-YYYY-N>', '学期（如 2025-2026-2，默认当前学期）')
    .option('-w, --week <number>', '教学周次（1-30，传入时返回官方日期）')
    .action(async (opts) => {
      print(
        await getTeachingSchedule({
          semester: opts.semester,
          week: opts.week ? intArg(opts.week, 'week') : undefined,
        }),
      );
    });

  teaching
    .command('exams')
    .description('查询已发布的个人考试安排')
    .option('-s, --semester <YYYY-YYYY-N>', '学期（默认当前学期）')
    .option('-p, --page <number>', '页码', '1')
    .action(async (opts) => {
      print(
        await getTeachingExams({
          semester: opts.semester,
          page: intArg(opts.page, 'page'),
        }),
      );
    });

  teaching
    .command('grades')
    .description('查询个人成绩单（不传 --semester 则查询全部学期）')
    .option('-s, --semester <YYYY-YYYY-N>', '学期')
    .option('-p, --page <number>', '页码', '1')
    .action(async (opts) => {
      print(
        await getTeachingGrades({
          semester: opts.semester,
          page: intArg(opts.page, 'page'),
        }),
      );
    });

  teaching
    .command('grade-details')
    .description('查询单学期课程分项成绩（平时/期中/期末等）')
    .requiredOption('-s, --semester <YYYY-YYYY-N>', '学期（必填）')
    .option('--course <courseCode>', '课程代码（传入则查询该课分项明细）')
    .option('--class-name <name>', '教学班名称（多教学班歧义时指定）')
    .option('-p, --page <number>', '课程列表页码', '1')
    .option('--component-page <number>', '分项页码', '1')
    .action(async (opts) => {
      print(
        await getTeachingGradeDetails({
          semester: opts.semester,
          courseCode: opts.course,
          className: opts.className,
          page: intArg(opts.page, 'page'),
          componentPage: intArg(opts.componentPage, 'componentPage'),
        }),
      );
    });

  teaching
    .command('gpa')
    .description('调用教务官方统计查询 GPA、学积分与同年级同专业排名')
    .requiredOption('--start <YYYY-YYYY-N>', '起始学期（含）')
    .requiredOption('--end <YYYY-YYYY-N>', '结束学期（含）')
    .option('--scope <core|all>', '课程范围：core(核心课程) 或 all(全部课程)，默认按学校规则')
    .option('--detail <counted|all>', '可选返回计入课程 (counted) 或全部课程 (all) 明细')
    .option('-p, --page <number>', '明细页码', '1')
    .action(async (opts) => {
      print(
        await getTeachingGpa({
          startSemester: opts.start,
          endSemester: opts.end,
          scope: opts.scope,
          detail: opts.detail,
          page: intArg(opts.page, 'page'),
        }),
      );
    });

  teaching
    .command('progress')
    .description('查询个人修业进度（不传 --module 列出模块，传入序号查该模块课程状态）')
    .option('-m, --module <number>', '修业模块序号（从 1 开始）')
    .action(async (opts) => {
      print(
        await getStudyProgress({
          module: opts.module ? intArg(opts.module, 'module') : undefined,
        }),
      );
    });

  teaching
    .command('plan')
    .description('查询专业培养计划课程清单')
    .requiredOption('--cohort <YYYY>', '入学年级（如 2024）')
    .option('--major <name>', '专业名称')
    .option('--course <keyword>', '课程名或课程代码')
    .option('-s, --semester <YYYY-YYYY-N>', '建议修读学期')
    .option('-p, --page <number>', '页码', '1')
    .action(async (opts) => {
      print(
        await getTrainingPlan({
          cohort: opts.cohort,
          major: opts.major,
          course: opts.course,
          semester: opts.semester,
          page: intArg(opts.page, 'page'),
        }),
      );
    });

  teaching
    .command('programs')
    .description('查询专业培养方案概览（最低学分、学制、原件附件）')
    .requiredOption('--cohort <YYYY>', '入学年级（如 2024）')
    .option('--major <name>', '专业名称')
    .option('-p, --page <number>', '页码', '1')
    .action(async (opts) => {
      print(
        await getProgramPlans({
          cohort: opts.cohort,
          major: opts.major,
          page: intArg(opts.page, 'page'),
        }),
      );
    });

  teaching
    .command('download-plan')
    .description('下载官方培养方案原件（PDF/DOCX）')
    .requiredOption('--cohort <YYYY>', '入学年级（如 2024）')
    .requiredOption('--program-id <id>', '由 teaching programs 返回的 programId')
    .option('--major <name>', '专业名称（与 programs 查询保持一致）')
    .option('-p, --page <number>', '页码', '1')
    .option('-d, --dir <directory>', '保存目录（默认 ~/.sjtu-canvas/downloads/program-plans）')
    .action(async (opts) => {
      print(
        await downloadProgramPlan({
          cohort: opts.cohort,
          major: opts.major,
          page: intArg(opts.page, 'page'),
          programId: opts.programId,
          destinationDir: opts.dir,
        }),
      );
    });

  teaching
    .command('equivalences <course>')
    .description('查询课程替代对照关系')
    .option('-p, --page <number>', '页码', '1')
    .action(async (course: string, opts) => {
      print(
        await getCourseEquivalences({
          course,
          page: intArg(opts.page, 'page'),
        }),
      );
    });

  teaching
    .command('offerings')
    .description('查询全校开课与教学班')
    .option('-s, --semester <YYYY-YYYY-N>', '学期（默认当前学期）')
    .option('--course <keyword>', '课程名或课程代码')
    .option('--department <name>', '开课院系')
    .option('--cohort <YYYY>', '面向对象年级')
    .option('--class-name <name>', '教学班名')
    .option('--gen-ed', '仅查通识课')
    .option('--no-gen-ed', '仅查非通识课')
    .option('-p, --page <number>', '页码', '1')
    .action(async (opts) => {
      print(
        await searchTeachingOfferings({
          semester: opts.semester,
          course: opts.course,
          department: opts.department,
          cohort: opts.cohort,
          className: opts.className,
          generalEducation: opts.genEd,
          page: intArg(opts.page, 'page'),
        }),
      );
    });

  teaching
    .command('syllabi <course>')
    .description('按课程名或代码搜索官方课程大纲列表')
    .option('-s, --semester <YYYY-YYYY-N>', '学期（默认当前学期）')
    .option('-p, --page <number>', '页码', '1')
    .action(async (course: string, opts) => {
      print(
        await searchTeachingSyllabi({
          semester: opts.semester,
          course,
          page: intArg(opts.page, 'page'),
        }),
      );
    });

  teaching
    .command('syllabus <syllabusId>')
    .description('读取课程大纲详情（含课程简介、目标、考核方式、章节、教材）')
    .action(async (syllabusId: string) => {
      print(await getTeachingSyllabus(syllabusId));
    });

  teaching
    .command('teaching-progress <courseCode>')
    .description('查询课程教学进度安排')
    .option('-s, --semester <YYYY-YYYY-N>', '学期（默认当前学期）')
    .option('--teacher <name>', '教师姓名')
    .option('--class-name <name>', '教学班名')
    .option('-w, --week <number>', '教学周次')
    .option('-p, --page <number>', '页码', '1')
    .action(async (courseCode: string, opts) => {
      print(
        await getTeachingProgress({
          semester: opts.semester,
          courseCode,
          teacher: opts.teacher,
          className: opts.className,
          week: opts.week ? intArg(opts.week, 'week') : undefined,
          page: intArg(opts.page, 'page'),
        }),
      );
    });

  // ==================== 研究生课表 (yjs.sjtu.edu.cn) ====================
  const grad = program
    .command('grad')
    .alias('yjs')
    .description('研究生教务系统 (yjs.sjtu.edu.cn)：个人课表查询');

  grad
    .command('schedule')
    .description('查询研究生个人课表')
    .option('-s, --semester <YYYY-YYYY-N>', '学期（如 2025-2026-2，默认当前学期）')
    .action(async (opts) => {
      print(await getGraduateSchedule({ semester: opts.semester }));
    });

  // ==================== 教务处通知 (jwc.sjtu.edu.cn) ====================
  const jwc = program
    .command('jwc')
    .description('交大教务处 (jwc.sjtu.edu.cn) 面向学生通知（公开无需登录）');

  jwc
    .command('notices')
    .description('列出教务处最新面向学生通知')
    .option('-p, --page <number>', '页码', '1')
    .option('-n, --limit <number>', '最多返回条数')
    .action(async (opts) => {
      print(
        await listJwcNotices({
          page: intArg(opts.page, 'page'),
          limit: opts.limit ? intArg(opts.limit, 'limit') : undefined,
        }),
      );
    });

  jwc
    .command('notice <url>')
    .description('读取教务处单篇通知正文（Markdown）及附件链接')
    .action(async (url: string) => {
      print(await getJwcNoticeDetail(url));
    });

  // ==================== 交大云盘 (pan.sjtu.edu.cn) ====================
  const pan = program
    .command('pan')
    .description('交大云盘 (pan.sjtu.edu.cn)：列目录、查看信息、下载、建目录、上传（写操作需确认）');

  pan
    .command('ls [remotePath]')
    .description('列出交大云盘目录内容（默认根目录）')
    .action(async (remotePath = '') => {
      print(await panList(remotePath));
    });

  pan
    .command('info <remotePath>')
    .description('查看交大云盘文件或目录元信息')
    .action(async (remotePath: string) => {
      print({ path: remotePath, info: await panInfo(remotePath) });
    });

  pan
    .command('download <remotePath>')
    .description('下载交大云盘文件到本地')
    .option('-o, --out <localPath>', '本地保存路径')
    .action(async (remotePath: string, opts) => {
      print(await panDownload(remotePath, opts.out));
    });

  pan
    .command('mkdir <remotePath>')
    .description('在交大云盘创建目录（需人工确认）')
    .option('--confirm-token <token>', '无桌面环境确认令牌')
    .action(async (remotePath: string, opts) => {
      print(await panMkdir(remotePath, opts.confirmToken));
    });

  pan
    .command('upload <localPath> <remotePath>')
    .description('上传本地文件到交大云盘（4MB 分块 + SHA-256 校验，需人工确认）')
    .option('--overwrite', '允许覆盖同名文件')
    .option('--confirm-token <token>', '无桌面环境确认令牌')
    .action(async (localPath: string, remotePath: string, opts) => {
      print(
        await panUpload(localPath, remotePath, {
          overwrite: Boolean(opts.overwrite),
          confirmToken: opts.confirmToken,
        }),
      );
    });

  // ==================== 选课社区 (course.sjtu.plus) ====================
  const jcourse = program
    .command('jcourse')
    .description('选课社区 (course.sjtu.plus)：课程/教师/评价查询与互动（写操作需人工确认）');

  jcourse
    .command('login')
    .description('绑定并验证选课社区 API Key')
    .requiredOption('-k, --key <apiKey>', '从 course.sjtu.plus 生成的 API Key')
    .action(async (opts) => {
      const user = await jcourseConnect(opts.key);
      print({ ok: true, user });
    });

  jcourse
    .command('logout')
    .description('清除本地保存的选课社区 API Key')
    .action(() => {
      clearJcourseKey();
      print({ ok: true, message: '已清除选课社区 API Key' });
    });

  jcourse
    .command('me')
    .description('校验当前选课社区账号')
    .action(async () => {
      print(await jcourseMe());
    });

  jcourse
    .command('filters')
    .description('查看选课社区课程/教师筛选项')
    .option('--teachers', '查看教师筛选项')
    .action(async (opts) => {
      print(opts.teachers ? await jcourseTeacherFilters() : await jcourseCourseFilters());
    });

  jcourse
    .command('courses')
    .description('搜索选课社区课程')
    .option('-q, --query <keyword>', '关键词')
    .option('--teacher-id <id>', '按教师 ID 筛选')
    .option('--list <followed|ignored>', '查看个人关注或忽略列表')
    .option('--department <name>', '开课院系')
    .option('--language <lang>', '授课语言')
    .option('--credit <number>', '学分')
    .option('--has-review', '仅看有评价课程')
    .option('--order-by <rating_score|rating_count|rating_avg>', '排序字段')
    .option('--asc', '升序排列')
    .option('-p, --page <number>', '页码')
    .option('--page-size <number>', '每页数量')
    .action(async (opts) => {
      print(
        await jcourseSearchCourses({
          q: opts.query,
          teacherId: opts.teacherId ? intArg(opts.teacherId, 'teacherId') : undefined,
          list: opts.list,
          department: opts.department,
          language: opts.language,
          credit: opts.credit !== undefined ? Number(opts.credit) : undefined,
          hasReview: opts.hasReview ? true : undefined,
          orderBy: opts.orderBy,
          ascend: opts.asc ? true : undefined,
          page: opts.page ? intArg(opts.page, 'page') : undefined,
          pageSize: opts.pageSize ? intArg(opts.pageSize, 'pageSize') : undefined,
        }),
      );
    });

  jcourse
    .command('hot')
    .description('查看选课社区热门课程')
    .option('--period <week|month>', '统计周期')
    .option('-n, --limit <number>', '数量限制')
    .action(async (opts) => {
      print(
        await jcourseHotCourses({
          period: opts.period,
          limit: opts.limit ? intArg(opts.limit, 'limit') : undefined,
        }),
      );
    });

  jcourse
    .command('course <courseId>')
    .description('查看单门课程详情（教师、评分、开课记录）')
    .action(async (courseId: string) => {
      print(await jcourseGetCourse(intArg(courseId, 'courseId')));
    });

  jcourse
    .command('teachers')
    .description('搜索教师')
    .option('-q, --query <keyword>', '关键词')
    .option('--department <name>', '院系')
    .option('--title <title>', '职称')
    .option('-p, --page <number>', '页码')
    .option('--page-size <number>', '每页数量')
    .action(async (opts) => {
      print(
        await jcourseSearchTeachers({
          q: opts.query,
          department: opts.department,
          title: opts.title,
          page: opts.page ? intArg(opts.page, 'page') : undefined,
          pageSize: opts.pageSize ? intArg(opts.pageSize, 'pageSize') : undefined,
        }),
      );
    });

  jcourse
    .command('teacher <teacherId>')
    .description('查看教师详情')
    .action(async (teacherId: string) => {
      print(await jcourseGetTeacher(intArg(teacherId, 'teacherId')));
    });

  jcourse
    .command('reviews')
    .description('搜索或查看课程评价')
    .option('--course-id <id>', '课程 ID')
    .option('--list <mine|followed>', '查看我的或关注课程的评价')
    .option('-q, --query <keyword>', '关键词')
    .option('-s, --semester <semester>', '学期')
    .option('--rating <1-5>', '评分筛选')
    .option('--order-by <like_count|created_at|updated_at>', '排序方式')
    .option('--asc', '升序')
    .option('-p, --page <number>', '页码')
    .option('--page-size <number>', '每页数量')
    .action(async (opts) => {
      print(
        await jcourseSearchReviews({
          courseId: opts.courseId ? intArg(opts.courseId, 'courseId') : undefined,
          list: opts.list,
          q: opts.query,
          semester: opts.semester,
          rating: opts.rating ? intArg(opts.rating, 'rating') : undefined,
          orderBy: opts.orderBy,
          ascend: opts.asc ? true : undefined,
          page: opts.page ? intArg(opts.page, 'page') : undefined,
          pageSize: opts.pageSize ? intArg(opts.pageSize, 'pageSize') : undefined,
        }),
      );
    });

  jcourse
    .command('review <reviewId>')
    .description('查看单条评价详情')
    .action(async (reviewId: string) => {
      print(await jcourseGetReview(intArg(reviewId, 'reviewId')));
    });

  jcourse
    .command('trend <courseId>')
    .description('查看课程各学期评分趋势与筛选项')
    .action(async (courseId: string) => {
      const id = intArg(courseId, 'courseId');
      const [trend, filters] = await Promise.all([
        jcourseReviewTrend(id),
        jcourseReviewFilters(id),
      ]);
      print({ courseId: id, trend, filters });
    });

  jcourse
    .command('enrollments')
    .description('查看个人选课社区选课记录')
    .action(async () => {
      print(await jcourseEnrollments());
    });

  jcourse
    .command('points')
    .description('查看选课社区个人积分记录')
    .option('-p, --page <number>', '页码')
    .option('--page-size <number>', '每页数量')
    .action(async (opts) => {
      print(
        await jcoursePoints({
          page: opts.page ? intArg(opts.page, 'page') : undefined,
          pageSize: opts.pageSize ? intArg(opts.pageSize, 'pageSize') : undefined,
        }),
      );
    });

  jcourse
    .command('announcements')
    .description('查看选课社区公告')
    .action(async () => {
      print(await jcourseAnnouncements());
    });

  // 选课社区写操作
  jcourse
    .command('notify <courseId> <level>')
    .description('修改课程关注状态：0=普通 1=关注 2=忽略（需人工确认）')
    .option('--confirm-token <token>', '无桌面环境确认令牌')
    .action(async (courseId: string, level: string, opts) => {
      const lv = Number(level);
      if (lv !== 0 && lv !== 1 && lv !== 2) throw new Error('level 必须为 0、1 或 2');
      print(await jcourseSetNotification(intArg(courseId, 'courseId'), lv, opts.confirmToken));
    });

  jcourse
    .command('post-review <courseId>')
    .description('发布课程评价（需人工确认）')
    .requiredOption('--rating <1-5>', '评分（1-5）')
    .requiredOption('--content <text>', '评价内容')
    .option('--score <score>', '成绩（如 A+ / 95）')
    .option('-s, --semester <semester>', '修读学期')
    .option('--confirm-token <token>', '无桌面环境确认令牌')
    .action(async (courseId: string, opts) => {
      print(
        await jcourseCreateReview(
          {
            courseId: intArg(courseId, 'courseId'),
            rating: intArg(opts.rating, 'rating'),
            content: opts.content,
            score: opts.score,
            semester: opts.semester,
          },
          opts.confirmToken,
        ),
      );
    });

  jcourse
    .command('edit-review <reviewId>')
    .description('修改已有课程评价（需人工确认）')
    .requiredOption('--rating <1-5>', '评分（1-5）')
    .requiredOption('--content <text>', '完整评价内容')
    .option('--score <score>', '成绩')
    .option('-s, --semester <semester>', '修读学期')
    .option('--confirm-token <token>', '无桌面环境确认令牌')
    .action(async (reviewId: string, opts) => {
      print(
        await jcourseUpdateReview(
          {
            reviewId: intArg(reviewId, 'reviewId'),
            rating: intArg(opts.rating, 'rating'),
            content: opts.content,
            score: opts.score,
            semester: opts.semester,
          },
          opts.confirmToken,
        ),
      );
    });

  jcourse
    .command('delete-review <reviewId>')
    .description('删除课程评价（需人工确认）')
    .option('--confirm-token <token>', '无桌面环境确认令牌')
    .action(async (reviewId: string, opts) => {
      print(await jcourseDeleteReview(intArg(reviewId, 'reviewId'), opts.confirmToken));
    });

  jcourse
    .command('vote <reviewId> <voteType>')
    .description('给评价投票：1=赞同 -1=反对 0=取消（需人工确认）')
    .option('--confirm-token <token>', '无桌面环境确认令牌')
    .action(async (reviewId: string, voteType: string, opts) => {
      const vt = Number(voteType);
      if (vt !== -1 && vt !== 0 && vt !== 1) throw new Error('voteType 必须为 -1、0 或 1');
      print(await jcourseVoteReview(intArg(reviewId, 'reviewId'), vt, opts.confirmToken));
    });

  jcourse
    .command('add-enrollment <courseId>')
    .description('添加选课社区选课记录（需人工确认）')
    .requiredOption('-s, --semester <semester>', '学期')
    .option('--confirm-token <token>', '无桌面环境确认令牌')
    .action(async (courseId: string, opts) => {
      print(
        await jcourseAddEnrollment(intArg(courseId, 'courseId'), opts.semester, opts.confirmToken),
      );
    });

  jcourse
    .command('delete-enrollment <enrollmentId>')
    .description('删除选课社区选课记录（需人工确认）')
    .option('--confirm-token <token>', '无桌面环境确认令牌')
    .action(async (enrollmentId: string, opts) => {
      print(await jcourseDeleteEnrollment(intArg(enrollmentId, 'enrollmentId'), opts.confirmToken));
    });
}
