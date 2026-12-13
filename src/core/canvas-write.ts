import { basename } from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { canvasJson, canvasRequest, type JsonRow } from './auth.js';
import { requireHumanConfirmation } from './confirm.js';

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' ? v : 0);

/** Canvas 官方三步文件上传协议：为作业提交上传单个本地文件，返回 Canvas file_id。 */
async function uploadSubmissionFile(
  courseId: number,
  assignmentId: number,
  filePath: string,
): Promise<{ id: number; displayName: string; size: number }> {
  const info = await stat(filePath);
  if (!info.isFile()) {
    throw new Error(`上传路径不是文件：${filePath}`);
  }
  const fileName = basename(filePath);
  const fileBytes = await readFile(filePath);

  // Step 1: 申请上传参数
  const initBody = new URLSearchParams({
    name: fileName,
    size: String(info.size),
    content_type: 'application/octet-stream',
  });
  const initData = await canvasJson<JsonRow>(
    `courses/${courseId}/assignments/${assignmentId}/submissions/self/files`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: initBody.toString(),
    },
  );

  const uploadUrl = str(initData.upload_url);
  const uploadParams = (initData.upload_params ?? {}) as Record<string, string>;
  if (!uploadUrl) {
    throw new Error('Canvas 未返回文件上传地址');
  }

  // Step 2: multipart 上传到对象存储
  const form = new FormData();
  for (const [k, v] of Object.entries(uploadParams)) {
    form.append(k, String(v));
  }
  form.append('file', new Blob([fileBytes]), fileName);

  const uploadResp = await fetch(uploadUrl, {
    method: 'POST',
    body: form,
    redirect: 'manual',
    signal: AbortSignal.timeout(120_000),
  });

  // Step 3: 若返回 3xx 重定向，带上 Canvas 鉴权确认上传结果
  let finalData: JsonRow;
  if (uploadResp.status >= 300 && uploadResp.status < 400) {
    const location = uploadResp.headers.get('location');
    await uploadResp.body?.cancel();
    if (!location) throw new Error('文件上传重定向缺少 Location');
    const confirmResp = await canvasRequest(location, { method: 'GET' });
    finalData = (await confirmResp.json()) as JsonRow;
  } else if (uploadResp.ok) {
    finalData = (await uploadResp.json()) as JsonRow;
  } else {
    throw new Error(`文件上传失败（HTTP ${uploadResp.status}）`);
  }

  const id = num(finalData.id);
  if (!id) throw new Error('文件上传完成但未返回有效 file_id');
  return {
    id,
    displayName: str(finalData.display_name) || fileName,
    size: info.size,
  };
}

export interface SubmitAssignmentInput {
  courseId: number;
  assignmentId: number;
  submissionType: 'online_text_entry' | 'online_url' | 'online_upload';
  body?: string;
  url?: string;
  filePaths?: string[];
  comment?: string;
  confirmToken?: string;
}

export async function submitAssignment(input: SubmitAssignmentInput) {
  // 预先拉取作业信息与校验本地文件，生成精准的人类可读确认摘要
  const assignment = await canvasJson(
    `courses/${input.courseId}/assignments/${input.assignmentId}?include[]=submission`,
  );
  const assignmentName = str(assignment.name) || `作业 #${input.assignmentId}`;
  const dueAt = str(assignment.due_at) || '未设置';
  const existingSub = (assignment.submission ?? {}) as JsonRow;
  const alreadySubmitted = Boolean(existingSub.submitted_at);

  const fileSummaries: string[] = [];
  if (input.submissionType === 'online_upload') {
    if (!input.filePaths?.length) {
      throw new Error('online_upload 模式至少需要提供一个本地文件路径');
    }
    for (const fp of input.filePaths) {
      const st = await stat(fp);
      if (!st.isFile()) throw new Error(`路径不是有效文件：${fp}`);
      fileSummaries.push(`${basename(fp)} (${(st.size / 1024).toFixed(1)} KB)`);
    }
  }

  const details = [
    `提交方式：${input.submissionType}`,
    `截止时间：${dueAt}`,
  ];
  if (input.body) details.push(`正文预览：${input.body.slice(0, 300)}`);
  if (input.url) details.push(`提交链接：${input.url}`);
  if (fileSummaries.length) details.push(`上传文件：${fileSummaries.join('、')}`);
  if (input.comment) details.push(`附带评语：${input.comment.slice(0, 200)}`);

  await requireHumanConfirmation(
    {
      action: 'submit_assignment',
      title: '提交 Canvas 作业',
      target: `课程 #${input.courseId} · ${assignmentName}`,
      details,
      warning: alreadySubmitted ? '该作业已有提交记录，本次提交将产生新的提交版本。' : undefined,
    },
    input.confirmToken,
  );

  const form = new URLSearchParams();
  form.append('submission[submission_type]', input.submissionType);

  let uploadedFiles: Array<{ id: number; displayName: string; size: number }> = [];
  if (input.submissionType === 'online_upload' && input.filePaths?.length) {
    uploadedFiles = [];
    for (const fp of input.filePaths) {
      uploadedFiles.push(await uploadSubmissionFile(input.courseId, input.assignmentId, fp));
    }
    for (const uf of uploadedFiles) {
      form.append('submission[file_ids][]', String(uf.id));
    }
  } else if (input.submissionType === 'online_text_entry') {
    if (!input.body) throw new Error('online_text_entry 必须提供 body');
    form.append('submission[body]', input.body);
  } else if (input.submissionType === 'online_url') {
    if (!input.url) throw new Error('online_url 必须提供 url');
    form.append('submission[url]', input.url);
  }

  if (input.comment) {
    form.append('comment[text_comment]', input.comment);
  }

  const result = await canvasJson(
    `courses/${input.courseId}/assignments/${input.assignmentId}/submissions`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    },
  );

  return {
    ok: true,
    submissionId: num(result.id),
    workflowState: str(result.workflow_state),
    submittedAt: str(result.submitted_at),
    uploadedFiles,
  };
}

export async function commentOnSubmission(input: {
  courseId: number;
  assignmentId: number;
  comment: string;
  confirmToken?: string;
}) {
  await requireHumanConfirmation(
    {
      action: 'comment_submission',
      title: '追加作业评语',
      target: `课程 #${input.courseId} · 作业 #${input.assignmentId}`,
      details: [`评语内容：${input.comment.slice(0, 300)}`],
    },
    input.confirmToken,
  );

  const form = new URLSearchParams({ 'comment[text_comment]': input.comment });
  const result = await canvasJson(
    `courses/${input.courseId}/assignments/${input.assignmentId}/submissions/self`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    },
  );
  return { ok: true, submissionId: num(result.id) };
}

export async function createDiscussion(input: {
  courseId: number;
  title: string;
  message: string;
  isAnnouncement?: boolean;
  confirmToken?: string;
}) {
  await requireHumanConfirmation(
    {
      action: 'create_discussion',
      title: input.isAnnouncement ? '发布课程公告' : '发表课程讨论帖',
      target: `课程 #${input.courseId}`,
      details: [`标题：${input.title}`, `内容预览：${input.message.slice(0, 300)}`],
      warning: '发帖后全班同学和教师均可见。',
    },
    input.confirmToken,
  );

  const form = new URLSearchParams({
    title: input.title,
    message: input.message,
    published: 'true',
    ...(input.isAnnouncement ? { is_announcement: 'true' } : {}),
  });

  const result = await canvasJson(`courses/${input.courseId}/discussion_topics`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  return {
    ok: true,
    topicId: num(result.id),
    htmlUrl: str(result.html_url),
  };
}

export async function replyDiscussion(input: {
  courseId: number;
  topicId: number;
  message: string;
  entryId?: number;
  confirmToken?: string;
}) {
  await requireHumanConfirmation(
    {
      action: 'reply_discussion',
      title: input.entryId ? '回复讨论楼层' : '回复课程讨论帖',
      target: `课程 #${input.courseId} · 讨论 #${input.topicId}${input.entryId ? ` · 楼层 #${input.entryId}` : ''}`,
      details: [`回复内容：${input.message.slice(0, 300)}`],
      warning: '回复后全班同学和教师均可见。',
    },
    input.confirmToken,
  );

  const path = input.entryId
    ? `courses/${input.courseId}/discussion_topics/${input.topicId}/entries/${input.entryId}/replies`
    : `courses/${input.courseId}/discussion_topics/${input.topicId}/entries`;

  const form = new URLSearchParams({ message: input.message });
  const result = await canvasJson(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  return { ok: true, entryId: num(result.id) };
}

export async function sendConversation(input: {
  conversationId?: number;
  recipients?: string[];
  subject?: string;
  body: string;
  confirmToken?: string;
}) {
  if (!input.conversationId && (!input.recipients || input.recipients.length === 0)) {
    throw new Error('发送新站内信必须提供 recipients，或提供 conversationId 回复已有会话');
  }

  await requireHumanConfirmation(
    {
      action: 'send_message',
      title: input.conversationId ? '回复 Canvas 站内信' : '发送 Canvas 站内信',
      target: input.conversationId
        ? `会话 #${input.conversationId}`
        : `接收人：${input.recipients?.join(', ')}`,
      details: [
        ...(input.subject ? [`主题：${input.subject}`] : []),
        `正文预览：${input.body.slice(0, 300)}`,
      ],
    },
    input.confirmToken,
  );

  if (input.conversationId) {
    const form = new URLSearchParams({ body: input.body });
    const result = await canvasJson(`conversations/${input.conversationId}/add_message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    return { ok: true, conversationId: num(result.id) || input.conversationId };
  }

  const form = new URLSearchParams({ body: input.body });
  if (input.subject) form.append('subject', input.subject);
  for (const r of input.recipients ?? []) {
    form.append('recipients[]', r);
  }
  const result = await canvasJson('conversations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  return { ok: true, result };
}

export async function markRead(input: {
  kind: 'discussion' | 'conversation';
  courseId?: number;
  id: number;
  confirmToken?: string;
}) {
  await requireHumanConfirmation(
    {
      action: 'mark_read',
      title: input.kind === 'discussion' ? '标记讨论/公告已读' : '标记站内信已读',
      target:
        input.kind === 'discussion'
          ? `课程 #${input.courseId} · 讨论 #${input.id}`
          : `站内信 #${input.id}`,
      details: ['将同步修改 Canvas 网页端的已读状态。'],
    },
    input.confirmToken,
  );

  if (input.kind === 'discussion') {
    if (!input.courseId) throw new Error('标记讨论已读必须提供 courseId');
    await canvasRequest(`courses/${input.courseId}/discussion_topics/${input.id}/read`, {
      method: 'PUT',
    });
    return { ok: true };
  }

  const form = new URLSearchParams({ 'conversation[workflow_state]': 'read' });
  await canvasRequest(`conversations/${input.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  return { ok: true };
}

export async function createCalendarEvent(input: {
  contextCode: string;
  title: string;
  startAt: string;
  endAt?: string;
  description?: string;
  locationName?: string;
  confirmToken?: string;
}) {
  await requireHumanConfirmation(
    {
      action: 'create_calendar_event',
      title: '创建 Canvas 日历事件',
      target: `${input.contextCode} · ${input.title}`,
      details: [
        `开始时间：${input.startAt}`,
        ...(input.endAt ? [`结束时间：${input.endAt}`] : []),
        ...(input.locationName ? [`地点：${input.locationName}`] : []),
      ],
    },
    input.confirmToken,
  );

  const form = new URLSearchParams({
    'calendar_event[context_code]': input.contextCode,
    'calendar_event[title]': input.title,
    'calendar_event[start_at]': input.startAt,
  });
  if (input.endAt) form.append('calendar_event[end_at]', input.endAt);
  if (input.description) form.append('calendar_event[description]', input.description);
  if (input.locationName) form.append('calendar_event[location_name]', input.locationName);

  const result = await canvasJson('calendar_events', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  return { ok: true, eventId: num(result.id), htmlUrl: str(result.html_url) };
}

export async function deleteCalendarEvent(input: {
  eventId: number;
  cancelReason?: string;
  confirmToken?: string;
}) {
  await requireHumanConfirmation(
    {
      action: 'delete_calendar_event',
      title: '删除 Canvas 日历事件',
      target: `日历事件 #${input.eventId}`,
      details: input.cancelReason ? [`原因：${input.cancelReason}`] : ['将从 Canvas 日历中永久删除该事件。'],
    },
    input.confirmToken,
  );

  const query = input.cancelReason
    ? `?${new URLSearchParams({ cancel_reason: input.cancelReason })}`
    : '';
  await canvasRequest(`calendar_events/${input.eventId}${query}`, { method: 'DELETE' });
  return { ok: true, eventId: input.eventId };
}
