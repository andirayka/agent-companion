// Android only. Watches one task from a foreground service while the app is not on screen.
import { requireNativeModule } from 'expo';

export default requireNativeModule<{
  /** Must be called while the app is visible: Android refuses a background start. */
  start(statusUrl: string): void;
  clearAlert(): void;
}>('TaskWatch');
