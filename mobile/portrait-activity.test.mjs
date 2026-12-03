import { expect, it } from 'vitest';
import { portraitActivity } from './portrait-activity.mjs';

const other = '<activity android:name=".Login" android:screenOrientation="landscape" android:configChanges="locale"/>';
const changes = 'orientation|screenSize|smallestScreenSize|screenLayout|keyboardHidden';

it.each(['', ' android:screenOrientation="fullUser"', ' android:screenOrientation="landscape"'])(
  'sets the game activity to portrait on fresh and previously patched builds (%s)', previous => {
    const input = `<application>${other}<activity android:name=".MainActivity"${previous} /></application>`;
    const output = portraitActivity(input);
    expect(output).toContain(other);
    expect(output).toContain('android:screenOrientation="portrait"');
    expect(output).toContain(`android:configChanges="${changes}"`);
    expect(portraitActivity(output)).toBe(output);
  },
);

it('retains existing WebView config flags and adds the missing screen changes once', () => {
  const input = '<activity android:configChanges="locale|keyboardHidden|orientation" android:name=".MainActivity"/>';
  const output = portraitActivity(input);
  expect(output.match(/android:configChanges="([^"]+)"/g)).toEqual([
    'android:configChanges="locale|keyboardHidden|orientation|screenSize|smallestScreenSize|screenLayout"',
  ]);
  expect(portraitActivity(output)).toBe(output);
});

it('fails a build that has no game activity', () => {
  expect(() => portraitActivity(other)).toThrow('missing .MainActivity');
});
