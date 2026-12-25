import { Scene, type Snapshot } from './scene';

let scene: Scene;
self.onmessage = ({ data }: MessageEvent<OffscreenCanvas | Snapshot | null>) => {
  if (data instanceof OffscreenCanvas) scene = new Scene(data);
  else scene.update(data);
};
