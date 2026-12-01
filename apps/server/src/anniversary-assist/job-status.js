/** 任务与核验状态：进行中阶段靠 claimed_at、attempted_at 区分；结束仅 ongoing/done/closed。 */
export const JOB_ONGOING = 'ongoing';
export const JOB_DONE = 'done';
export const JOB_CLOSED = 'closed';
export const PENDING_JOB_STATUSES = [JOB_ONGOING];

export const VERIFY_OPEN = 'open';
export const VERIFY_CONFIRMED = 'confirmed';
export const VERIFY_CLOSED = 'closed';

export function jobCanClaim(job, now) {
  return job?.status === JOB_ONGOING && job.claimed_at == null && Number(job.bind_expires_at) > now;
}

/** 仅未登记发送时可 reject。 */
export function jobCanReject(job) {
  return job?.status === JOB_ONGOING && job.attempted_at == null;
}

export function jobCanRegisterAttempt(job) {
  return job?.claimed_at != null && job.attempted_at == null &&
    (job.status === JOB_ONGOING || (job.status === JOB_CLOSED && job.result == null));
}

export function jobAwaitingVerify(job) {
  return job?.status === JOB_ONGOING && job.attempted_at != null;
}

/** 超时释放的已发送任务仍可凭原游戏记录补账。 */
export function jobAcceptsProof(job) {
  return job?.attempted_at != null && (job.status === JOB_ONGOING || job.status === JOB_CLOSED);
}

export function jobUnclaimed(job) {
  return job?.status === JOB_ONGOING && job.claimed_at == null;
}
