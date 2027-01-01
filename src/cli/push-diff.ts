/**
 * ABOUTME: How push compares saving a setup file onto a DevTune setup with what that setup holds: the fields the save
 * changes (`changedFields`), which push prints before it replaces a setup, and whether the save sends what the setup
 * holds already (`sameSave`), which links an unlinked file without saving.
 */
import { canonical } from '../setup/link';
import type { SetupFile } from '../setup/schema';
import type { DevtuneSetup, DevtuneSetupList } from './devtune-setups';
import { UsageError } from './errors';
import {
  OMITTED_REQUEST,
  pushRequest,
  type PushRequest,
  sameSavedCheck,
  savedCheckFields,
} from './push-payload';

/**
 * The fields saving `file` onto `existing` changes, named as the file names them (check.command, stacks): where its
 * save leaves the setup other than saving DevTune's own setup as a file (`held`) would. What the file leaves out and
 * the save keeps as DevTune holds it, such as a check's files beside its command, is no change. Lists are compared as
 * sets.
 */
export function changedFields(
  file: SetupFile,
  held: SetupFile,
  existing: DevtuneSetup,
  list: DevtuneSetupList,
): string[] {
  let a: PushRequest;
  let b: PushRequest;
  try {
    a = pushRequest(file, existing, list, '');
    b = pushRequest(held, existing, list, '');
  } catch (error) {
    if (error instanceof UsageError) return [];
    throw error;
  }
  const [mine, theirs] = [savedFields(a, existing), savedFields(b, existing)];
  const checks = savedCheckFields(file, held, existing.check);
  Object.assign(mine, checks.mine);
  Object.assign(theirs, checks.theirs);
  return [...new Set([...Object.keys(mine), ...Object.keys(theirs)])]
    .filter(
      (key) => canonical(asSet(mine[key])) !== canonical(asSet(theirs[key])),
    )
    .map((field) =>
      field.startsWith('check.values.')
        ? `${field} (${JSON.stringify(theirs[field]) ?? 'unset'} to ${JSON.stringify(mine[field]) ?? 'unset'})`
        : field,
    );
}

/**
 * What a save leaves the setup holding, by the file's field names, whichever shape it takes: the setup shape sends
 * only the requests it changes, so the rest are what `current` holds; "omitted" is a request left out.
 */
function savedFields(
  request: PushRequest,
  current: DevtuneSetup,
): Record<string, unknown> {
  const { body } = request;
  const requests = {
    ...current.requests,
    ...(body.requests as Record<string, string | null> | undefined),
  };
  return {
    'tools.own': isJobBody(body) ? body.own_tool_key : body.tool_key,
    'tools.competitors': body.competitor_tool_keys,
    // Only the job shape lists every tool; a file adding a tool outside its category takes it.
    tools: isJobBody(body) ? body.tools : undefined,
    stacks: body.environment_ids,
    mcp_server: body.mcp_server,
    asset_delivery: body.asset_delivery ?? heldAssetDelivery(current),
    agents: body.agent_models,
    ...Object.fromEntries(
      Object.entries(requests).map(([intent, text]) => [
        `requests.${intent}`,
        text === OMITTED_REQUEST ? null : (text ?? null),
      ]),
    ),
  };
}

/** Which page asset the job DevTune holds is about delivering, which a save without one keeps. */
const heldAssetDelivery = (setup: DevtuneSetup) =>
  setup.asset_delivery ?? 'none';

/** Whether a save is in the job shape: it has a job line. */
const isJobBody = (body: PushRequest['body']) => Object.hasOwn(body, 'job');

const asSet = (value: unknown) =>
  Array.isArray(value) ? value.map(canonical).toSorted() : value;

/**
 * Whether saving `file` onto `existing` sends what saving DevTune's own setup as a file would: the
 * same content once the save's defaults are filled in, such as signal lists a file leaves empty or
 * out. A file push can't save is not the same.
 */
export function sameSave(
  file: SetupFile,
  held: SetupFile,
  existing: DevtuneSetup,
  list: DevtuneSetupList,
  repositoryStacks: string[] | undefined,
) {
  try {
    const a = pushRequest(file, existing, list, '', repositoryStacks);
    const b = pushRequest(held, existing, list, '');
    // A setup's stacks are a set: DevTune lists them in its own order, which a file or detection needn't match. The
    // check is compared whole against its default, since a save treats false as unset and check.default is false.
    const content = ({
      environment_ids: ids,
      ...body
    }: PushRequest['body']) => {
      delete body.check;
      return canonical(
        saveContent({
          ...body,
          asset_delivery: body.asset_delivery ?? heldAssetDelivery(existing),
          environment_ids: Array.isArray(ids) ? ids.toSorted() : ids,
        }),
      );
    };
    return (
      isJobBody(a.body) === isJobBody(b.body) &&
      content(a.body) === content(b.body) &&
      sameSavedCheck(file, held, existing.check)
    );
  } catch (error) {
    if (error instanceof UsageError) return false;
    throw error;
  }
}

/** A save body without what a save treats as unset: null, false, and empty lists and objects. */
function saveContent(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(saveContent);
  if (!value || typeof value !== 'object') return value;
  const kept: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    const each = saveContent(field);
    const unset =
      each === null ||
      each === false ||
      (Array.isArray(each) && each.length === 0) ||
      (typeof each === 'object' &&
        each !== null &&
        Object.keys(each).length === 0);
    if (!unset) kept[key] = each;
  }
  return kept;
}
