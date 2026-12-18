import { useEffect, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import { Camera, X, Zap, ZapOff, RefreshCw, AlertCircle } from 'lucide-react';
import { soundFx } from '../utils/audio';

interface CameraBarcodeScannerProps {
  onScan: (barcode: string) => void;
  onClose: () => void;
}

export function CameraBarcodeScanner({ onScan, onClose }: CameraBarcodeScannerProps) {
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [torchOn, setTorchOn] = useState<boolean>(false);
  const [torchSupported, setTorchSupported] = useState<boolean>(false);
  const [cameras, setCameras] = useState<{ id: string; label: string }[]>([]);
  const [activeCameraId, setActiveCameraId] = useState<string | null>(null);
  const [isInitializing, setIsInitializing] = useState<boolean>(true);

  const scannerRef = useRef<Html5Qrcode | null>(null);
  const lastScannedTimeRef = useRef<number>(0);
  const containerId = 'interactive-camera-barcode-reader';

  useEffect(() => {
    let mounted = true;

    async function initScanner() {
      try {
        setIsInitializing(true);
        setErrorMessage(null);

        // Get list of available cameras
        const devices = await Html5Qrcode.getCameras();
        if (!devices || devices.length === 0) {
          throw new Error('No video cameras found on this device.');
        }

        if (!mounted) return;
        setCameras(devices);

        // Prefer environment (back) camera
        const backCamera = devices.find(
          (d) =>
            d.label.toLowerCase().includes('back') ||
            d.label.toLowerCase().includes('rear') ||
            d.label.toLowerCase().includes('environment')
        );
        const selectedId = backCamera ? backCamera.id : devices[0].id;
        setActiveCameraId(selectedId);

        const html5QrCode = new Html5Qrcode(containerId, {
          formatsToSupport: [
            Html5QrcodeSupportedFormats.UPC_A,
            Html5QrcodeSupportedFormats.UPC_E,
            Html5QrcodeSupportedFormats.EAN_13,
            Html5QrcodeSupportedFormats.EAN_8,
            Html5QrcodeSupportedFormats.CODE_128,
            Html5QrcodeSupportedFormats.CODE_39,
            Html5QrcodeSupportedFormats.CODE_93,
            Html5QrcodeSupportedFormats.ITF,
            Html5QrcodeSupportedFormats.QR_CODE,
            Html5QrcodeSupportedFormats.DATA_MATRIX,
          ],
          verbose: false,
        });

        scannerRef.current = html5QrCode;

        await html5QrCode.start(
          selectedId,
          {
            fps: 15,
            qrbox: { width: 280, height: 160 },
            aspectRatio: 1.333,
          },
          (decodedText) => {
            const now = Date.now();
            // Prevent immediate repeated scans within 1.2s
            if (now - lastScannedTimeRef.current > 1200) {
              lastScannedTimeRef.current = now;
              soundFx.playScanSuccess();
              onScan(decodedText.trim());
            }
          },
          () => {
            // Frame scanned with no code found, normal loop
          }
        );

        // Test if torch is supported
        try {
          const capabilities = html5QrCode.getRunningTrackCapabilities();
          if (capabilities && (capabilities as any).torch) {
            setTorchSupported(true);
          }
        } catch {
          setTorchSupported(false);
        }

        if (mounted) {
          setIsInitializing(false);
        }
      } catch (err: any) {
        console.error('Camera initialization failed:', err);
        if (mounted) {
          setIsInitializing(false);
          setErrorMessage(err.message || 'Unable to access camera. Please allow camera permissions.');
        }
      }
    }

    initScanner();

    return () => {
      mounted = false;
      if (scannerRef.current) {
        scannerRef.current
          .stop()
          .then(() => {
            scannerRef.current?.clear();
          })
          .catch((e) => console.log('Scanner stop err:', e));
      }
    };
  }, []);

  const handleToggleTorch = async () => {
    if (!scannerRef.current || !torchSupported) return;
    try {
      const nextState = !torchOn;
      await scannerRef.current.applyVideoConstraints({
        advanced: [{ torch: nextState }] as any,
      });
      setTorchOn(nextState);
    } catch (e) {
      console.error('Failed to toggle torch:', e);
    }
  };

  const handleSwitchCamera = async () => {
    if (cameras.length <= 1 || !scannerRef.current) return;
    const currentIndex = cameras.findIndex((c) => c.id === activeCameraId);
    const nextIndex = (currentIndex + 1) % cameras.length;
    const nextCamera = cameras[nextIndex];

    try {
      setIsInitializing(true);
      await scannerRef.current.stop();
      setActiveCameraId(nextCamera.id);
      await scannerRef.current.start(
        nextCamera.id,
        {
          fps: 15,
          qrbox: { width: 280, height: 160 },
          aspectRatio: 1.333,
        },
        (decodedText) => {
          const now = Date.now();
          if (now - lastScannedTimeRef.current > 1200) {
            lastScannedTimeRef.current = now;
            soundFx.playScanSuccess();
            onScan(decodedText.trim());
          }
        },
        () => {}
      );
      setIsInitializing(false);
    } catch (err: any) {
      setIsInitializing(false);
      setErrorMessage(err.message || 'Failed to switch camera');
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex flex-col items-center justify-center px-3 sm:px-4 pt-[max(env(safe-area-inset-top,0px),2.75rem)] md:pt-4 pb-[max(env(safe-area-inset-bottom,0px),4.25rem)] md:pb-4">
      <div className="relative w-full max-w-lg max-h-[calc(100dvh-7rem)] bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl overflow-hidden flex flex-col">
        {/* Top Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800 bg-slate-900/90">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-amber-500/20 text-amber-400 flex items-center justify-center">
              <Camera className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-semibold text-white text-base">Camera Barcode Scanner</h3>
              <p className="text-xs text-slate-400">Position barcode inside the viewfinder</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-9 h-9 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white flex items-center justify-center transition-colors"
            title="Close Camera"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Video Viewport */}
        <div className="relative bg-black flex items-center justify-center min-h-[300px] overflow-hidden">
          <div id={containerId} className="w-full h-full min-h-[300px]" />

          {/* Viewfinder Reticle Overlay */}
          <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
            <div className="relative w-72 h-44 border-2 border-amber-400/80 rounded-2xl shadow-[0_0_20px_rgba(245,158,11,0.3)]">
              {/* Corner brackets */}
              <div className="absolute -top-1 -left-1 w-5 h-5 border-t-4 border-l-4 border-amber-400 rounded-tl-lg" />
              <div className="absolute -top-1 -right-1 w-5 h-5 border-t-4 border-r-4 border-amber-400 rounded-tr-lg" />
              <div className="absolute -bottom-1 -left-1 w-5 h-5 border-b-4 border-l-4 border-amber-400 rounded-bl-lg" />
              <div className="absolute -bottom-1 -right-1 w-5 h-5 border-b-4 border-r-4 border-amber-400 rounded-br-lg" />

              {/* Animated laser scanline */}
              <div className="absolute left-2 right-2 h-0.5 bg-gradient-to-r from-transparent via-amber-400 to-transparent shadow-[0_0_8px_#f59e0b] animate-scanline" />
            </div>
          </div>

          {/* Initializing / Loading Indicator */}
          {isInitializing && (
            <div className="absolute inset-0 bg-slate-950/80 flex flex-col items-center justify-center gap-3">
              <RefreshCw className="w-8 h-8 text-amber-400 animate-spin" />
              <p className="text-sm font-medium text-slate-200">Starting Camera Feed...</p>
            </div>
          )}

          {/* Error notice */}
          {errorMessage && (
            <div className="absolute inset-0 bg-slate-950/95 flex flex-col items-center justify-center p-6 text-center gap-3">
              <AlertCircle className="w-10 h-10 text-rose-500" />
              <h4 className="text-white font-semibold">Camera Access Required</h4>
              <p className="text-sm text-slate-400 max-w-sm">{errorMessage}</p>
              <button
                onClick={onClose}
                className="mt-2 px-5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-medium text-sm transition-colors"
              >
                Use Hardware Scanner or Keyboard
              </button>
            </div>
          )}
        </div>

        {/* Controls Bar */}
        <div className="px-5 py-4 border-t border-slate-800 bg-slate-900/90 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {torchSupported && (
              <button
                onClick={handleToggleTorch}
                className={`px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                  torchOn
                    ? 'bg-amber-400 text-slate-950 shadow-md shadow-amber-400/20'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {torchOn ? <Zap className="w-4 h-4 fill-slate-950" /> : <ZapOff className="w-4 h-4" />}
                Flashlight
              </button>
            )}

            {cameras.length > 1 && (
              <button
                onClick={handleSwitchCamera}
                className="px-3 py-2 rounded-xl text-xs font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700 flex items-center gap-1.5 transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Flip Camera
              </button>
            )}
          </div>

          <button
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
