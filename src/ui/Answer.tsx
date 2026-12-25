import { memo, useRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Part } from '../task/view.ts';
import { color } from './theme.ts';

type Props = { parts: Part[]; events: number; batching: boolean; onToggle: () => void };

/** The agent's output: only the typed blocks of `view.ts`, all of them inert. */
export const Answer = memo(function Answer({ parts, events, batching, onToggle }: Props) {
  // How often the answer was rendered, to compare batching on and off.
  const renders = useRef(0);
  if (parts.length > 0) renders.current += 1;

  return (
    <View style={styles.answer}>
      {parts.map((part, i) => {
        switch (part.kind) {
          case 'text':
            return <Text key={i} testID="answer" style={styles.text}>{part.text}</Text>;
          case 'step':
            return <Text key={i} style={styles.step}>✓ {part.label}</Text>;
          case 'code':
            return <Text key={i} style={styles.code}>{part.code}</Text>;
          case 'link':
            return (
              <View key={i} style={styles.note}>
                <Text style={styles.noteText}>Link from the agent: {part.label}</Text>
                <Text style={styles.noteText}>{part.url}</Text>
                <Text style={styles.noteHint}>Shown as text. The app does not open it.</Text>
              </View>
            );
          case 'unsupported':
            return (
              <View key={i} style={styles.note}>
                <Text style={styles.noteHint}>Unsupported “{part.type}” content was not shown.</Text>
              </View>
            );
        }
      })}
      {parts.length > 0 && (
        <Pressable testID="stats" onPress={onToggle} hitSlop={8}>
          <Text style={styles.stats}>
            events {events} · renders {renders.current} · batching {batching ? 'on' : 'off'}
          </Text>
        </Pressable>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  answer: { gap: 10 },
  text: { fontSize: 20, lineHeight: 29, color: color.ink },
  step: { fontSize: 18, color: color.green, fontWeight: '600' },
  code: { fontFamily: 'monospace', fontSize: 16, color: color.ink, backgroundColor: color.card, padding: 12, borderRadius: 8 },
  note: { borderWidth: 1, borderColor: color.line, borderRadius: 8, padding: 12, gap: 2 },
  noteText: { fontSize: 16, color: color.ink },
  noteHint: { fontSize: 15, color: color.muted },
  stats: { fontSize: 14, color: color.muted },
});
