
import type { ImageData } from '../types';

export const convertFileToImageData = (file: File): Promise<ImageData> => {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      return reject(new Error('Invalid file type. Please upload an image.'));
    }

    const reader = new FileReader();

    reader.onload = () => {
      const dataUrl = reader.result as string;
      // The result includes the full data URL header, e.g., "data:image/jpeg;base64,..."
      // We need to split it to get just the base64 part.
      const base64 = dataUrl.split(',')[1];
      if (!base64) {
        return reject(new Error('Failed to read base64 data from file.'));
      }
      resolve({
        dataUrl,
        base64,
        mimeType: file.type,
      });
    };

    reader.onerror = (error) => {
      reject(error);
    };

    reader.readAsDataURL(file);
  });
};
