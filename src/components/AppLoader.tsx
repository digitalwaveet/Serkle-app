import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { SplashScreen } from '@capacitor/splash-screen';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import './SerkleKOpening.css';

interface AppLoaderProps {
  fadeOut?: boolean;
  onAnimationExitPoint?: () => void;
}

const ASSETS = '/opening/';
const MOTION_MS = 1220;
const EXIT_POINT_MS = 1550;

async function decodeImage(file: string) {
  const image = new Image();
  image.src = ASSETS + file;
  await image.decode();
}

export const AppLoader = ({ fadeOut = false, onAnimationExitPoint }: AppLoaderProps) => {
  const reduced = useReducedMotion();
  const [prepared, setPrepared] = useState(false);
  const [motionUrl, setMotionUrl] = useState('');
  const [finished, setFinished] = useState(false);
  const [animationStartedAt, setAnimationStartedAt] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    let url = '';
    let frame = 0;
    let timeout = 0;
    let nativeTimeout = 0;
    const controller = new AbortController();

    // A fresh image URL starts the one-shot animation on this mount.
    const motion = async () => {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const response = await fetch(ASSETS + 'serkle-k-opening.webp', { signal: controller.signal });
      if (!response.ok) throw new Error('Opening artwork unavailable');
      const blob = await response.blob();
      if (active && !controller.signal.aborted) url = URL.createObjectURL(blob);
    };

    const deadline = new Promise<void>((resolve) => {
      timeout = window.setTimeout(() => { controller.abort(); resolve(); }, 1200);
    });
    const artwork = Promise.allSettled([
      motion(), decodeImage('serkle-k-start.png'), decodeImage('serkle-gradient-wordmark.png'),
      decodeImage('serkle-snow-pattern.png'),
    ]);

    void Promise.race([artwork, deadline]).then(() => {
      window.clearTimeout(timeout);
      if (!active) return;
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(async () => {
          if (!active) return;
          if (Capacitor.isNativePlatform()) {
            await Promise.race([
              SplashScreen.hide({ fadeOutDuration: 0 }).catch((error) => {
                console.warn('Unable to release native splash screen:', error);
              }),
              new Promise<void>((resolve) => {
                nativeTimeout = window.setTimeout(resolve, 250);
              }),
            ]);
            window.clearTimeout(nativeTimeout);
          }
          if (!active) return;
          setMotionUrl(url);
          setPrepared(true);
        });
      });
    });

    return () => {
      active = false;
      controller.abort();
      clearTimeout(timeout);
      clearTimeout(nativeTimeout);
      cancelAnimationFrame(frame);
      if (url) URL.revokeObjectURL(url);
    };
  }, []);

  useEffect(() => {
    if (!prepared) return;
    const staticOpening = reduced || !motionUrl;
    if (staticOpening) setFinished(true);
    if (!staticOpening && animationStartedAt === null && !finished) return;
    const elapsed = animationStartedAt === null ? 0 : performance.now() - animationStartedAt;
    const hold = staticOpening || finished ? undefined : window.setTimeout(() => setFinished(true), Math.max(0, MOTION_MS - elapsed));
    const exit = window.setTimeout(() => onAnimationExitPoint?.(), staticOpening || animationStartedAt === null ? 180 : Math.max(0, EXIT_POINT_MS - elapsed));
    return () => { clearTimeout(hold); clearTimeout(exit); };
  }, [prepared, reduced, motionUrl, finished, animationStartedAt, onAnimationExitPoint]);

  useEffect(() => {
    if (!prepared || !motionUrl || animationStartedAt !== null || finished) return;
    const deadline = window.setTimeout(() => setFinished(true), 1200);
    return () => clearTimeout(deadline);
  }, [prepared, motionUrl, animationStartedAt, finished]);

  const showWord = reduced || finished || (prepared && !motionUrl);
  return (
    <div className={`serkle-opening serkle-k-opening${fadeOut ? ' is-exiting' : ''}${reduced ? ' is-reduced-motion' : ''}`}
      role="status" aria-label="Serkle is opening">
      <div className="serkle-k-stage" aria-hidden="true">
        {showWord ? (
          <img className="serkle-k-word" src={ASSETS + 'serkle-gradient-wordmark.png'} alt="" />
        ) : (
          <img className="serkle-k-frame" src={prepared ? motionUrl : ASSETS + 'serkle-k-start.png'} alt=""
            onLoad={() => {
              if (prepared && motionUrl) setAnimationStartedAt((started) => started ?? performance.now());
            }}
            onError={() => setFinished(true)} />
        )}
      </div>
      {prepared && (animationStartedAt !== null || showWord) && <div className="serkle-opening__loading serkle-k-wait" aria-hidden="true">
        <span>Loading</span>
        <div className="serkle-opening__loading-track"><span className="serkle-opening__loading-glide" /></div>
      </div>}
    </div>
  );
};
