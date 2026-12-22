/** ABOUTME: Client-safe local journey arguments and the only evidence the CLI exports. */
import { z } from 'zod';

const goal = z.enum(['project', 'draft']);

export const journeyTarget = z.strictObject({
  port: z
    .string()
    .regex(/^[1-9][0-9]{3,4}$/)
    .refine((s) => Number(s) >= 1024 && Number(s) <= 65535),
  route: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  goal,
});

const milestones = [
  'signup_submitted',
  'mail_received',
  'email_verified',
  'creation_submitted',
  'status_checked',
] as const;

const reasons = {
  created: 'pass',
  absent: 'not_reached',
  approval_required: 'human_needed',
  invalid_mail: 'unmeasured',
  denied: 'unmeasured',
  cancelled: 'unmeasured',
  timed_out: 'unmeasured',
  app_unavailable: 'unmeasured',
  browser_unavailable: 'unmeasured',
  check_local_state: 'unmeasured',
} as const;

export type JourneyReason = keyof typeof reasons;
type JourneyGoal = z.infer<typeof goal>;

export function journeyReport(
  goal: JourneyGoal,
  completed: number,
  reason: JourneyReason,
) {
  return {
    kind: 'browser_journey' as const,
    goal,
    milestones: milestones.slice(0, completed),
    outcome: reasons[reason],
    reason,
  };
}
