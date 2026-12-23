/** Recording formats in order of preference. Safari only records MP4. */
const RECORDING_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/mp4;codecs=mp4a.40.2',
  'audio/webm',
  'audio/mp4',
];

export const chooseRecorderMimeType = (): string => (
  RECORDING_MIME_TYPES.find((type) => MediaRecorder.isTypeSupported?.(type)) ?? ''
);

/** File extension for what the browser actually recorded. */
export const recordingExtension = (mimeType: string): 'm4a' | 'ogg' | 'wav' | 'webm' => {
  if (mimeType.includes('mp4')) return 'm4a';
  if (mimeType.includes('ogg')) return 'ogg';
  if (mimeType.includes('wav')) return 'wav';
  return 'webm';
};
