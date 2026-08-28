import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI, GenerateVideosOperation } from "@google/genai";

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    }
  }
});

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '50mb' }));

  app.post("/api/edit-image", async (req, res) => {
    try {
      const { base64ImageData, mimeType, prompt } = req.body;
      const response = await ai.models.generateContent({
        model: 'gemini-3.1-flash-lite-image',
        contents: {
          parts: [
            {
              inlineData: {
                data: base64ImageData,
                mimeType: mimeType,
              },
            },
            {
              text: prompt || "Edit this image",
            },
          ],
        },
      });

      let responseImageBase64 = null;
      for (const part of response.candidates?.[0]?.content?.parts || []) {
        if (part.inlineData) {
          responseImageBase64 = part.inlineData.data;
          break;
        }
      }

      if (!responseImageBase64) {
        throw new Error('No image data found in the API response.');
      }
      res.json({ base64: responseImageBase64 });
    } catch (err: any) {
      console.error("Image generation error:", err);
      res.status(500).json({ error: err.message || "Failed to generate image" });
    }
  });

  app.post("/api/generate-video", async (req, res) => {
    try {
      const { base64ImageData, mimeType, prompt, duration } = req.body;
      const durationText = duration || '5s';
      const augmentedPrompt = prompt 
        ? `${prompt} (Target video duration: ${durationText})` 
        : `Generate a cinematic video (Target video duration: ${durationText})`;

      const requestPayload: any = {
        model: 'veo-3.1-lite-generate-preview',
        prompt: augmentedPrompt,
        config: {
          numberOfVideos: 1,
          resolution: '720p',
          aspectRatio: '16:9'
        }
      };

      if (base64ImageData) {
        requestPayload.image = {
          imageBytes: base64ImageData,
          mimeType: mimeType || 'image/png',
        };
      }

      const operation = await ai.models.generateVideos(requestPayload);
      res.json({ operationName: operation.name });
    } catch (err: any) {
      console.error("Video generation error:", err);
      res.status(500).json({ error: err.message || "Failed to start video generation" });
    }
  });

  app.post("/api/video-status", async (req, res) => {
    try {
      const { operationName } = req.body;
      const op = new GenerateVideosOperation();
      op.name = operationName;
      const updated = await ai.operations.getVideosOperation({ operation: op });
      res.json({ done: updated.done });
    } catch (err: any) {
      console.error("Video status error:", err);
      res.status(500).json({ error: err.message || "Failed to check video status" });
    }
  });

  app.post("/api/video-download", async (req, res) => {
    try {
      const { operationName } = req.body;
      const op = new GenerateVideosOperation();
      op.name = operationName;
      const updated = await ai.operations.getVideosOperation({ operation: op });
      
      const uri = updated.response?.generatedVideos?.[0]?.video?.uri;
      if (!uri) {
        throw new Error("Video URI not available");
      }
      
      const videoRes = await fetch(uri, {
        headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY! },
      });
      
      if (!videoRes.ok || !videoRes.body) {
        throw new Error(`Failed to fetch video from ${uri}: ${videoRes.statusText}`);
      }

      res.setHeader('Content-Type', 'video/mp4');
      videoRes.body.pipeTo(
        new WritableStream({
          write(chunk) {
            res.write(chunk);
          },
          close() {
            res.end();
          },
        })
      );
    } catch (err: any) {
      console.error("Video download error:", err);
      res.status(500).json({ error: err.message || "Failed to download video" });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*all', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
