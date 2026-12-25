import { StyleSheet, Text, View } from 'react-native';
import { readAction } from '../task/view.ts';
import type { Approval } from '../task/view.ts';
import { color } from './theme.ts';
import type { Refused } from './useTask.ts';

const REFUSALS: Record<Refused['reason'], string> = {
  changed: 'Refused: the action changed. Nothing was sent.',
  expired: 'Refused: the approval expired. Nothing was sent.',
  decided: 'Refused: this was already decided the other way.',
  unknown: 'Refused: the server does not know this approval.',
  unreadable: 'Refused: this action cannot be shown.',
  unreachable: 'No answer from the server. Try again: it runs at most once.',
};

const HEADINGS: Record<Approval['outcome'], string> = {
  pending: 'Approve this action?',
  approved: 'Approved',
  executed: 'Executed once',
  rejected: 'Rejected. Nothing was sent.',
  expired: 'Expired. Nothing was sent.',
};

type Props = { approval: Approval; expired: boolean; secondsLeft: number; refused: Refused | null };

/** Every field of the action that will be hashed and executed. */
export function ApprovalCard({ approval, expired, secondsLeft, refused }: Props) {
  const fields = readAction(approval.action);
  const outcome = approval.outcome === 'pending' && expired ? 'expired' : approval.outcome;
  const time = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`;

  return (
    <View testID="approval-card" style={[styles.card, outcome === 'pending' && styles.pending]}>
      <Text style={styles.heading}>{HEADINGS[outcome]}</Text>
      {approval.changed && outcome === 'pending' && (
        <Text style={styles.warning}>The action changed while it was waiting. Read it again.</Text>
      )}
      {refused && <Text testID="refusal" style={styles.warning}>{REFUSALS[refused.reason]}</Text>}
      {fields ? (
        fields.map(([name, value]) => (
          <View key={name}>
            <Text style={styles.name}>{name}</Text>
            <Text style={styles.value}>{value}</Text>
          </View>
        ))
      ) : (
        <Text style={styles.warning}>This action cannot be shown, so it cannot be approved.</Text>
      )}
      {outcome === 'pending' && <Text style={styles.hint}>Expires in {time}</Text>}
      {approval.receipt && <Text style={styles.hint}>{approval.receipt}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: color.card, borderRadius: 14, padding: 16, gap: 8 },
  pending: { backgroundColor: color.amberCard, borderWidth: 2, borderColor: color.amber },
  heading: { fontSize: 24, fontWeight: '800', color: color.ink },
  warning: { fontSize: 18, fontWeight: '700', color: color.red },
  name: { fontSize: 13, fontWeight: '700', color: color.muted, textTransform: 'uppercase' },
  value: { fontSize: 19, color: color.ink },
  hint: { fontSize: 15, color: color.muted },
});
