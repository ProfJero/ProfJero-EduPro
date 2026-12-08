import { describe, expect, it } from 'vitest';
import { chunkText, pickVoice } from '@/components/ListenButton';
import { deriveTitle } from '@/features/notes/NoteEditor';
import { noteWhere } from '@/features/notes/notes';

const v = (lang: string, localService = true, name = lang) => ({ lang, localService, name, default: false, voiceURI: name }) as SpeechSynthesisVoice;

describe('Listen: voice choice', () => {
  it('prefers en-GB, then any English voice, else none', () => {
    expect(pickVoice([v('fr-FR'), v('en-US'), v('en-GB')])?.lang).toBe('en-GB');
    expect(pickVoice([v('fr-FR'), v('en_GB', false)])?.lang).toBe('en_GB');
    expect(pickVoice([v('fr-FR'), v('en-NG')])?.lang).toBe('en-NG');
    expect(pickVoice([v('en-GB', false, 'net'), v('en-GB', true, 'local')])?.name).toBe('local');
    expect(pickVoice([v('fr-FR')])).toBeNull();
  });
});

describe('Listen: pieces', () => {
  it('keeps short text whole and splits long text at sentence ends', () => {
    expect(chunkText('One. Two.')).toEqual(['One. Two.']);
    const long = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
    const parts = chunkText(long);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 220)).toBe(true);
    expect(parts.join(' ').replace(/\s+/g, ' ')).toBe(long);
  });
  it('breaks a single very long sentence at spaces without losing words', () => {
    const words = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');
    const parts = chunkText(words);
    expect(parts.every((p) => p.length <= 220)).toBe(true);
    expect(parts.join(' ').split(' ').length).toBe(120);
  });
  it('ignores empty text', () => { expect(chunkText('   \n ')).toEqual([]); });
});

describe('Notes', () => {
  it('makes a title from the first line when none is typed', () => {
    expect(deriveTitle('\n  Cells are the unit of life\nmore')).toBe('Cells are the unit of life');
    expect(deriveTitle('x'.repeat(80))).toHaveLength(58);
    expect(deriveTitle('')).toBe('');
  });
  it('says where a note belongs', () => {
    expect(noteWhere({ course_id: 'c', course_title: 'Biology' })).toBe('Biology');
    expect(noteWhere({ course_id: null, course_title: 'Biology' })).toBe('From a removed course: Biology');
    expect(noteWhere({ course_id: null, course_title: null })).toBe('General note');
  });
});
