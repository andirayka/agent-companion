import { useEffect, useRef, useState } from 'react';
import type { ComponentRef } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { View as TaskView } from '../task/view.ts';
import { Answer } from './Answer.tsx';
import { ApprovalCard } from './ApprovalCard.tsx';
import { color } from './theme.ts';
import { useTask } from './useTask.ts';

function Button({ id, label, onPress, tone = color.blue, disabled = false }: {
  id: string; label: string; onPress: () => void; tone?: string; disabled?: boolean;
}) {
  return (
    <Pressable
      testID={id}
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, { backgroundColor: tone }, disabled && styles.disabled]}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

/**
 * True once the server's clock has passed `expiresAt`. One timer and no ticking countdown,
 * so a screen that waits for the user stays still.
 */
function useExpired(expiresAt: number | undefined, offset: { current: number }) {
  const [, wake] = useState(0);
  const left = () => (expiresAt ?? Infinity) - Date.now() - offset.current;
  useEffect(() => {
    if (expiresAt === undefined) return;
    const id = setTimeout(() => wake((n) => n + 1), Math.max(0, left()) + 50);
    return () => clearTimeout(id);
  }, [expiresAt]);
  return left() <= 0;
}

function statusOf(view: TaskView, online: boolean, expired: boolean): [string, string] {
  if (!online) return ['Reconnecting…', color.red];
  switch (view.approval?.outcome) {
    case 'pending':
      return expired ? ['Expired', color.red] : ['Needs your approval', color.amber];
    case 'executed':
      return ['Executed once', color.green];
    case 'rejected':
      return ['Rejected', color.muted];
    case 'expired':
      return ['Expired', color.red];
    default:
      return view.done ? ['Done', color.green] : ['Working…', color.blue];
  }
}

export function TaskScreen() {
  const task = useTask();
  const { view } = task;
  const approval = view.approval;
  const expired = useExpired(
    approval?.outcome === 'pending' ? approval.expiresAt : undefined,
    task.clockOffset,
  );
  const [status, tone] = statusOf(view, task.online, expired);

  // A replaced action has to be opened on purpose before it can be approved, so that a
  // tap aimed at the old one cannot approve the new one.
  const [reviewed, setReviewed] = useState<string | null>(null);
  const needsReview = !!approval?.changed && reviewed !== approval.id;
  const refused = task.refused && (needsReview || task.refused.approvalId === approval?.id) ? task.refused : null;
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  // Refused as changed: this card is out of date, and the new one has not arrived yet.
  const stale = task.refused?.reason === 'changed' && task.refused.approvalId === approval?.id;

  if (!task.task) {
    return (
      <SafeAreaView style={styles.screen}>
        <View style={styles.home}>
          <Text style={styles.title}>Agent Companion</Text>
          <Text style={styles.subtitle}>A scripted stand-in agent on your computer. No AI model.</Text>
          {task.task === undefined ? (
            <Text style={styles.subtitle}>{task.online ? 'Connecting…' : 'Cannot reach the server.'}</Text>
          ) : (
            <>
              <Button id="start-summary" label="Summarise the build" onPress={() => task.startTask('summary')} />
              <Button id="start-release" label="Email the release note" onPress={() => task.startTask('release')} />
              <Text style={styles.subtitle}>The second one takes longer and asks before it sends.</Text>
              {!task.online && <Text style={styles.warning}>Cannot reach the server.</Text>}
            </>
          )}
        </View>
      </SafeAreaView>
    );
  }

  const pending = approval?.outcome === 'pending' && !expired;
  const finished = view.done || expired;

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.header}>
        <Text style={styles.heading}>{view.title || 'Loading…'}</Text>
        <Text testID="status" style={[styles.status, { color: tone }]}>{status}</Text>
        {task.notificationsOff && !view.done && (
          <Text style={styles.warning}>Notifications are off. You will not be told when approval is needed.</Text>
        )}
      </View>
      <ScrollView
        ref={scroll}
        style={styles.body}
        contentContainerStyle={styles.content}
        onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}>
        <Answer
          key={task.task.taskId}
          parts={view.parts}
          events={view.lastSeq}
          batching={task.batching}
          onToggle={task.toggleBatching}
        />
        {approval && (
          <ApprovalCard
            approval={approval}
            expired={expired}
            // Server time shown on the phone's clock.
            expiresAt={new Date(approval.expiresAt - task.clockOffset.current)}
            refused={refused}
          />
        )}
      </ScrollView>
      <View style={styles.footer}>
        {pending && needsReview && (
          <Button id="review" label="I want to review the new action" tone={color.amber} onPress={() => setReviewed(approval.id)} />
        )}
        {pending && !needsReview && (
          <View style={styles.row}>
            <View style={styles.cell}>
              <Button id="reject" label="Reject" tone={color.muted} disabled={task.sending} onPress={() => task.respond(approval, 'rejected')} />
            </View>
            <View style={styles.cell}>
              <Button id="approve" label="Approve" tone={color.green} disabled={task.sending || stale} onPress={() => task.respond(approval, 'approved')} />
            </View>
          </View>
        )}
        {finished && <Button id="new-task" label="New task" onPress={task.newTask} />}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.paper },
  home: { flex: 1, justifyContent: 'center', padding: 24, gap: 16 },
  title: { fontSize: 36, fontWeight: '800', color: color.ink },
  subtitle: { fontSize: 18, color: color.muted },
  header: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 10, borderBottomWidth: 1, borderColor: color.line, gap: 2 },
  heading: { fontSize: 24, fontWeight: '800', color: color.ink },
  status: { fontSize: 18, fontWeight: '700' },
  warning: { fontSize: 16, fontWeight: '600', color: color.red },
  body: { flex: 1 },
  content: { padding: 20, gap: 16 },
  footer: { paddingHorizontal: 20, paddingVertical: 10, gap: 8 },
  row: { flexDirection: 'row', gap: 12 },
  cell: { flex: 1 },
  button: { minHeight: 60, borderRadius: 14, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  disabled: { opacity: 0.45 },
  buttonText: { color: color.paper, fontSize: 20, fontWeight: '700', textAlign: 'center' },
});
