import { useState, useEffect, useRef } from "react";
import Vapi from "@vapi-ai/web";
import { Button } from "@/components/ui/button";
import { Phone, PhoneOff, Loader2 } from "lucide-react";

const ASSISTANT_ID = "019c31ef-8955-48d1-b047-73386035b7b3";

type CallState = "idle" | "connecting" | "active" | "ending";

export default function VapiCallButton({ className }: { className?: string }) {
  const [callState, setCallState] = useState<CallState>("idle");
  const [ready, setReady] = useState(false);
  const vapiRef = useRef<Vapi | null>(null);

  useEffect(() => {
    fetch("/api/client-config")
      .then((r) => r.json())
      .then(({ vapiPublicKey }: { vapiPublicKey: string }) => {
        if (!vapiPublicKey) return;

        const vapi = new Vapi(vapiPublicKey);
        vapiRef.current = vapi;

        vapi.on("call-start", () => setCallState("active"));
        vapi.on("call-end", () => setCallState("idle"));
        vapi.on("error", () => setCallState("idle"));

        setReady(true);
      })
      .catch(() => {});

    return () => {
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
          Connecting…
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
