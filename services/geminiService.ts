
export const editImage = async (base64ImageData: string, mimeType: string, prompt: string): Promise<string> => {
  const response = await fetch('/api/edit-image', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ base64ImageData, mimeType, prompt }),
  });

  if (!response.ok) {
    const errorData = await response.json();
    throw new Error(errorData.error || 'Failed to edit image');
  }

  const data = await response.json();
  return data.base64;
};

export const generateVideo = async (prompt: string, duration: string, base64ImageData?: string | null, mimeType?: string | null): Promise<string> => {
  const response = await fetch('/api/generate-video', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ prompt, duration, base64ImageData, mimeType }),
  });

  if (!response.ok) {
    const errorData = await response.json();
    throw new Error(errorData.error || 'Failed to start video generation');
  }

  const data = await response.json();
  return data.operationName;
};

export const checkVideoStatus = async (operationName: string): Promise<boolean> => {
  const response = await fetch('/api/video-status', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ operationName }),
  });

  if (!response.ok) {
    const errorData = await response.json();
    throw new Error(errorData.error || 'Failed to check video status');
  }

  const data = await response.json();
  return data.done;
};

export const downloadVideo = async (operationName: string): Promise<string> => {
  const response = await fetch('/api/video-download', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ operationName }),
  });

  if (!response.ok) {
    throw new Error('Failed to download video');
  }

  const blob = await response.blob();
  return URL.createObjectURL(blob);
};
