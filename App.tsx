import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { TaskScreen } from './src/ui/TaskScreen.tsx';

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <TaskScreen />
    </SafeAreaProvider>
  );
}
