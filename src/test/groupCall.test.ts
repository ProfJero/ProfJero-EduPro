import { describe, expect, it } from 'vitest';
import { jitsiJoinUrl } from '@/features/connect/GroupCall';

describe('jitsiJoinUrl', () => {
  it('joins with microphone and camera off and the student’s name', () => {
    const u = jitsiJoinUrl('https://meet.jit.si/ProfJeroEdu-Group-abcdefgh12345678', 'Ama "A" Mensah');
    expect(u.startsWith('https://meet.jit.si/ProfJeroEdu-Group-abcdefgh12345678#')).toBe(true);
    expect(u).toContain('config.startWithAudioMuted=true');
    expect(u).toContain('config.startWithVideoMuted=true');
    expect(decodeURIComponent(u.split('userInfo.displayName=')[1])).toBe('"Ama \\"A\\" Mensah"');
  });
  it('works without a name', () => {
    expect(jitsiJoinUrl('https://meet.jit.si/x')).not.toContain('displayName');
  });
});
