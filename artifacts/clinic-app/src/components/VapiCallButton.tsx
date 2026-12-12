import { useState, useEffect, useRef } from "react";
import Vapi from "@vapi-ai/web";
import { Button } from "@/components/ui/button";
import { Phone, PhoneOff, Loader2 } from "lucide-react";

const ASSISTANT_ID = "019c31ef-8955-48d1-b047-73386035b7b3";

type CallState = "idle" | "connecting" | "active" | "ending";

// Plays the classic phone ringback tone (440 Hz + 480 Hz, 2 s on / 4 s off).
// Must be called from a user-gesture handler so the AudioContext is allowed.
// Returns a stop function.
function startRingback(): () => void {
  const AC = window.AudioContext ?? (window as any).webkitAudioContext;
  if (!AC) return () => {};

  const ctx = new AC() as AudioContext;
  let stopped = false;
  let timerId: ReturnType<typeof setTimeout>;

  function scheduleRing() {
    if (stopped) return;

    const now = ctx.currentTime;
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();

    osc1.type = "sine";
    osc1.frequency.value = 440;
    osc2.type = "sine";
    osc2.frequency.value = 480;

    // Soft fade-in / fade-out to avoid clicks
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.25, now + 0.05);
    gain.gain.setValueAtTime(0.25, now + 1.9);
    gain.gain.linearRampToValueAtTime(0, now + 2.0);

    osc1.connect(gain);
    osc2.connect(gain);
    gain.connect(ctx.destination);

    osc1.start(now);
    osc1.stop(now + 2.0);
    osc2.start(now);
    osc2.stop(now + 2.0);

    // 2 s ring + 4 s silence = 6 s cycle
    timerId = setTimeout(scheduleRing, 6000);
  }

  scheduleRing();

  return () => {
    stopped = true;
    clearTimeout(timerId);
    ctx.close();
  };
}

export default function VapiCallButton({ className }: { className?: string }) {
  const [callState, setCallState] = useState<CallState>("idle");
  const [ready, setReady] = useState(false);
  const vapiRef = useRef<Vapi | null>(null);
  const stopRingRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    fetch("/api/client-config")
      .then((r) => r.json())
      .then(({ vapiPublicKey }: { vapiPublicKey: string }) => {
        if (!vapiPublicKey) return;

        const vapi = new Vapi(vapiPublicKey);
        vapiRef.current = vapi;

        vapi.on("call-start", () => {
          stopRingRef.current?.();
          stopRingRef.current = null;
          setCallState("active");
        });
        vapi.on("call-end", () => {
          stopRingRef.current?.();
          stopRingRef.current = null;
          setCallState("idle");
        });
        vapi.on("error", () => {
          stopRingRef.current?.();
          stopRingRef.current = null;
          setCallState("idle");
        });

        setReady(true);
      })
      .catch(() => {});

    return () => {
      stopRingRef.current?.();
      vapiRef.current?.stop();
    };
  }, []);

  function handleClick() {
    const vapi = vapiRef.current;
    if (!vapi) return;

    if (callState === "active") {
      setCallState("ending");
      vapi.stop();
    } else if (callState === "idle") {
      setCallState("connecting");
      stopRingRef.current = startRingback();
      vapi.start(ASSISTANT_ID);
    }
  }

  return (
    <Button
      type="button"
      variant={callState === "active" ? "destructive" : "outline"}
      onClick={handleClick}
      disabled={!ready || callState === "connecting" || callState === "ending"}
      className={`gap-2 ${className ?? ""}`}
    >
      {callState === "connecting" ? (
        <>
          <Loader2 className="w-4 h-4 animate-spin" />
          Calling…
        </>
      ) : callState === "active" ? (
        <>
          <PhoneOff className="w-4 h-4" />
          End Call
        </>
      ) : callState === "ending" ? (
        <>
          <Loader2 className="w-4 h-4 animate-spin" />
          Ending…
        </>
      ) : (
        <>
          <Phone className="w-4 h-4" />
          Call Assistant
        </>
      )}
    </Button>
  );
}
