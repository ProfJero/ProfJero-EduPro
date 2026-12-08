import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Lightbulb, Save } from 'lucide-react';
import { Button, Card, CardBody, Field, Textarea, useToast } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import { fmt } from './notes';

export const KEY_POINTS_MAX = 2000;

/** Teacher: the lesson's "Key points" summary (plain text), shown to students at the end of the lesson. */
export function KeyPointsEditor({ lessonId }: { lessonId: string }) {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['key-points-edit', lessonId],
    queryFn: async () => {
      const { data, error } = await supabase.from('lesson_key_points').select('body').eq('lesson_id', lessonId).maybeSingle();
      if (error) throw error;
      return data?.body ?? '';
    },
  });
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (q.data !== undefined) setText(q.data); }, [q.data]);
  const changed = q.data !== undefined && text.trim() !== q.data.trim();
  const over = text.length > KEY_POINTS_MAX;

  const save = async () => {
    if (!changed || over) return;
    setBusy(true);
    const body = text.trim();
    const { error } = body
      ? await supabase.from('lesson_key_points').upsert({ lesson_id: lessonId, body }, { onConflict: 'lesson_id' })
      : await supabase.from('lesson_key_points').delete().eq('lesson_id', lessonId);
    setBusy(false);
    if (error) { toast.error('Key points not saved', error.message); return; }
    qc.setQueryData(['key-points-edit', lessonId], body);
    void qc.invalidateQueries({ queryKey: ['lesson-blocks', lessonId] });
    toast.success(body ? 'Key points saved' : 'Key points removed');
  };

  return (
    <Card data-testid="key-points-editor"><CardBody className="space-y-3">
      <div className="flex items-center gap-2"><Lightbulb className="h-5 w-5 text-sun-600" /><h2 className="font-bold">Key points</h2></div>
      <Field label="Summary for students" hint={<span className={cn(over && 'font-semibold text-red-700')}>Shown at the end of the lesson, with Listen and “Copy to my notes”. {fmt(text.length)} of {fmt(KEY_POINTS_MAX)} characters.</span>}>
        <Textarea value={text} rows={5} placeholder={'e.g.\n• A variable stores a value.\n• Use = to give a variable a value.'} disabled={q.isLoading}
          onChange={(e) => setText(e.target.value)} data-testid="key-points-input" />
      </Field>
      <div className="flex justify-end">
        <Button size="sm" leftIcon={<Save className="h-4 w-4" />} disabled={!changed || over} loading={busy} onClick={() => void save()}>Save key points</Button>
      </div>
    </CardBody></Card>
  );
}
