import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

test('the native open action requests the desktop primary window', async () => {
  const source = await readFile(join(process.cwd(), 'native/src/DSHNativeNotifier.m'), 'utf8');

  // `dsh://open` is handled by the desktop app to restore, show and focus its
  // primary window. It must be sent alongside the session-routing action.
  assert.match(source, /\[NSURL URLWithString:@"dsh:\/\/open"\]/);
  assert.match(source, /\[\[NSWorkspace sharedWorkspace\] openURL:url\]/);
  assert.match(source, /BOOL focusSent = FocusDeepSeekHarness\(\);/);
  assert.match(source, /focus=%@/);

  // A rejected open still carries the action to the Host so a running client
  // may be able to navigate and the log can distinguish activation failures.
  const activation = source.indexOf('didActivateNotification:');
  const actionWrite = source.indexOf('AppendJSONLine(PathInDataDir(@"helper-actions.ndjson"), action);');
  assert.ok(activation >= 0 && actionWrite > activation);

  const executable = await readFile(
    join(process.cwd(), 'native/DSHNativeNotifier.app/Contents/MacOS/DSHNativeNotifier'),
  );
  assert.ok(executable.includes(Buffer.from('dsh://open')), 'the committed binary must include the window deep link');
});
