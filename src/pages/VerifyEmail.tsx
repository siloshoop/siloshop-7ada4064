import { useEffect, useRef, useState } from "react";
import { getPendingVerifyEmail, clearSignUpDraft, setLastEmail, readSignUpSecret } from "@/lib/authDrafts";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { Loader2, MailCheck, CheckCircle2, AlertCircle, Send, Eye, EyeOff } from "lucide-react";
import { getAuthRedirectOrigin } from "@/lib/shareUrl";

const RESEND_COOLDOWN = 60;
const EXPIRY_SECONDS = 600;
const ISSUED_KEY = "siloshop_otp_issued_at";

// The provider keeps only the most recent code per email: remember when the
// newest one was issued so the countdown survives a page refresh and always
// describes the code the user actually has.
const readIssuedAt = (email: string): number | null => {
  try {
    const raw = sessionStorage.getItem(ISSUED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { email?: string; at?: number };
    if (!parsed?.at || (parsed.email || "") !== email) return null;
    return parsed.at;
  } catch {
    return null;
  }
};

const writeIssuedAt = (email: string, at: number) => {
  try {
    sessionStorage.setItem(ISSUED_KEY, JSON.stringify({ email, at }));
  } catch {
    /* storage unavailable */
  }
};

const remainingFrom = (at: number | null) => {
  if (!at) return EXPIRY_SECONDS;
  return Math.max(0, EXPIRY_SECONDS - Math.floor((Date.now() - at) / 1000));
};

const VerifyEmail = () => {
  const [params] = useSearchParams();
  const emailParam = params.get("email") || getPendingVerifyEmail();
  const justSignedUp = params.get("sent") === "1";
  const [email, setEmail] = useState(emailParam);
  const [code, setCode] = useState("");
  // The account password proves this is the person who signed up, so nobody
  // else can use up their code attempts. Prefilled from the form they just used.
  const location = useLocation();
  const [password, setPassword] = useState(
    () => (location.state as { password?: string } | null)?.password || readSignUpSecret().password || "",
  );
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [expiresIn, setExpiresIn] = useState(() => remainingFrom(readIssuedAt(emailParam)));
  const [sendState, setSendState] = useState<"idle" | "checking" | "sending" | "sent" | "error">("idle");
  const [sendMessage, setSendMessage] = useState("");
  const autoResentRef = useRef(false);
  const navigate = useNavigate();
  const { toast } = useToast();

  useEffect(() => {
    const t = setInterval(() => {
      setResendCooldown((c) => (c > 0 ? c - 1 : 0));
      setExpiresIn((e) => (e > 0 ? e - 1 : 0));
    }, 1000);
    return () => clearInterval(t);
  }, []);

  const triggerResend = async (silent = false) => {
    if (!email) {
      if (!silent) toast({ title: "أدخل البريد الإلكتروني", variant: "destructive" });
      return;
    }
    if (resendCooldown > 0) return;

    try {
      setSendState("sending");
      setSendMessage("جاري إرسال رمز التحقق إلى بريدك...");
      const { error } = await supabase.auth.resend({ type: "signup", email, options: { emailRedirectTo: `${getAuthRedirectOrigin()}/` } });
      if (error) throw error;
      setResendCooldown(RESEND_COOLDOWN);
      writeIssuedAt(email, Date.now());
      setExpiresIn(EXPIRY_SECONDS);
      setCode("");
      setSendState("sent");
      setSendMessage(`تم إرسال رمز مكوّن من 6 أرقام إلى ${email}. تحقق من صندوق الوارد وأيضاً مجلد الرسائل غير المرغوب فيها.`);
      if (!silent) toast({ title: "تم إرسال رمز جديد", description: "تحقق من بريدك الإلكتروني" });
    } catch (err) {
      const msg = (err as Error)?.message || "";
      if (/already/i.test(msg) && !/rate limit|only request this/i.test(msg)) {
        setSendState("error");
        setSendMessage("هذا الحساب مفعّل مسبقاً، يمكنك تسجيل الدخول مباشرة");
        toast({ title: "الحساب مفعّل مسبقاً", description: "يمكنك تسجيل الدخول" });
        navigate("/auth");
        return;
      }
      // A provider rate limit means a code was just sent — that is not a failure.
      if (/rate limit|too many|only request this/i.test(msg)) {
        const wait = Number(msg.match(/after (\d+) second/)?.[1] ?? RESEND_COOLDOWN);
        setResendCooldown(wait);
        setSendState("sent");
        setSendMessage(
          `تم إرسال رمز التحقق إلى ${email} مسبقاً. تحقق من صندوق الوارد ومجلد الرسائل غير المرغوب فيها، ويمكنك إعادة الإرسال بعد ${wait} ثانية.`,
        );
        if (!silent) {
          toast({ title: "الرمز مُرسل بالفعل", description: "تحقق من بريدك الإلكتروني" });
        }
        return;
      }
      setSendState("error");
      setSendMessage("تعذّر إرسال رمز التحقق، حاول مرة أخرى");
      if (!silent) toast({ title: "تعذّر إرسال الرمز", description: msg, variant: "destructive" });
    }
  };

  useEffect(() => {
    if (!emailParam || autoResentRef.current) return;
    autoResentRef.current = true;
    if (justSignedUp) {
      // Sign-up already delivered the code; a second send would only hit the
      // provider rate limit and show a false error.
      setResendCooldown(RESEND_COOLDOWN);
      const issuedAt = readIssuedAt(emailParam);
      if (!issuedAt) writeIssuedAt(emailParam, Date.now());
      setExpiresIn(remainingFrom(issuedAt ?? Date.now()));
      setSendState("sent");
      setSendMessage(
        `تم إرسال رمز مكوّن من 6 أرقام إلى ${emailParam}. تحقق من صندوق الوارد وأيضاً مجلد الرسائل غير المرغوب فيها.`,
      );
      return;
    }
    triggerResend(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emailParam]);

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (code.length !== 6) {
      toast({ title: "الرمز يجب أن يتكون من 6 أرقام", variant: "destructive" });
      return;
    }
    if (!password) {
      toast({ title: "أدخل كلمة مرور الحساب", variant: "destructive" });
      return;
    }
    setLoading(true);
    try {
      // The 6-digit code is issued, stored and validated by our own backend
      // (single use, 10-minute expiry). It returns a one-time token we exchange
      // for a session, exactly like the provider's own confirmation flow.
      const { data, error: fnError } = await supabase.functions.invoke("verify-email-otp", {
        body: { email: email.trim().toLowerCase(), code, password },
      });
      const result = (data ?? {}) as { success?: boolean; token_hash?: string; error?: string };
      if (fnError || !result.success || !result.token_hash) {
        const reason = result.error || "code_invalid";
        const messages: Record<string, string> = {
          code_expired: "انتهت صلاحية الرمز، اضغط إعادة إرسال الرمز للحصول على رمز جديد",
          code_used: "تم استخدام هذا الرمز مسبقاً، اضغط إعادة إرسال الرمز",
          no_code: "لا يوجد رمز صالح لهذا البريد، اضغط إعادة إرسال الرمز",
          too_many_attempts: "عدد المحاولات كبير، اضغط إعادة إرسال الرمز للحصول على رمز جديد",
          code_invalid: "الرمز غير صحيح. الرمز الصالح هو الموجود في أحدث رسالة وصلتك فقط",
          invalid_code_format: "الرمز يجب أن يتكون من 6 أرقام",
          password_invalid: "كلمة المرور غير صحيحة. أدخل كلمة المرور التي أنشأت بها الحساب",
        };
        const err = new Error(messages[reason] || messages.code_invalid);
        (err as Error & { handled?: boolean }).handled = true;
        throw err;
      }
      const { error } = await supabase.auth.verifyOtp({
        token_hash: result.token_hash,
        type: "magiclink",
      });
      if (error) throw error;
      writeIssuedAt(email, 0);
      toast({ title: "تم تفعيل الحساب بنجاح", description: "مرحباً بك!" });
      // If this account has a pending seller application, route to it.
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        // Verified signup staff alerts are created atomically by the auth lifecycle trigger.
        clearSignUpDraft();
        setLastEmail(email);
        const { data: app } = await supabase
          .from("seller_applications")
          .select("status")
          .eq("user_id", user.id)
          .maybeSingle();
        if (app) { navigate("/seller/application"); return; }
      }
      clearSignUpDraft();
      navigate("/");
    } catch (err) {
      const msg = (err as Error)?.message || "";
      const handled = (err as Error & { handled?: boolean })?.handled === true;
      let description = handled ? msg : "الرمز غير صحيح. تأكد من إدخال الرمز الموجود في آخر رسالة وصلتك";
      if (!handled && /expired|invalid/i.test(msg)) {
        description = expiresIn > 0
          ? "الرمز غير صحيح أو تم استبداله. الرمز الصالح هو الموجود في أحدث رسالة وصلتك فقط"
          : "انتهت صلاحية الرمز، اضغط إعادة إرسال الرمز للحصول على رمز جديد";
      }
      if (!/كلمة المرور/.test(description)) setCode("");
      setSendState(expiresIn > 0 ? "sent" : "error");
      setSendMessage(description);
      toast({ title: "فشل التحقق", description, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  const mm = String(Math.floor(expiresIn / 60)).padStart(2, "0");
  const ss = String(expiresIn % 60).padStart(2, "0");
  const busy = sendState === "checking" || sendState === "sending";

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-primary/5 via-background to-accent/5 p-4">
      <Card className="w-full max-w-md shadow-2xl">
        <CardHeader className="space-y-1 text-center">
          <div className="flex justify-center mb-4">
            <div className="w-16 h-16 bg-gradient-to-br from-primary to-accent rounded-2xl flex items-center justify-center">
              <MailCheck className="w-8 h-8 text-primary-foreground" />
            </div>
          </div>
          <CardTitle className="text-2xl font-bold">تحقق من بريدك الإلكتروني</CardTitle>
          <CardDescription>
            أرسلنا رمزاً مكوّناً من 6 أرقام إلى بريدك، أدخله لتفعيل الحساب
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleVerify} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="verify-email">البريد الإلكتروني</Label>
              <Input
                id="verify-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={loading || !!emailParam}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="verify-password">كلمة المرور</Label>
              <div className="relative">
                <Input
                  id="verify-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={loading}
                  className="pl-20"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute left-2 top-1/2 -translate-y-1/2"
                  aria-label={showPassword ? "إخفاء كلمة المرور" : "إظهار كلمة المرور"}
                  onClick={() => setShowPassword(!showPassword)}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">كلمة المرور التي أنشأت بها الحساب، للتأكد من أنك صاحبه.</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="otp">رمز التحقق</Label>
              <Input
                id="otp"
                inputMode="numeric"
                maxLength={6}
                placeholder="000000"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                className="text-center text-2xl tracking-[0.5em] font-mono"
                disabled={loading}
              />
              <p className="text-xs text-muted-foreground text-center">
                {expiresIn > 0
                  ? `صالح لمدة ${mm}:${ss}`
                  : "انتهت صلاحية الرمز، اضغط إعادة الإرسال"}
              </p>
            </div>

            {sendMessage && (
              <div
                className={`flex items-start gap-2 rounded-lg border p-3 text-sm ${
                  sendState === "error"
                    ? "border-destructive/40 bg-destructive/10 text-destructive"
                    : sendState === "sent"
                      ? "border-primary/40 bg-primary/10 text-foreground"
                      : "border-border bg-muted/50 text-muted-foreground"
                }`}
                role="status"
                aria-live="polite"
              >
                {busy ? (
                  <Loader2 className="h-4 w-4 mt-0.5 animate-spin shrink-0" />
                ) : sendState === "error" ? (
                  <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0 text-primary" />
                )}
                <span>{sendMessage}</span>
              </div>
            )}

            <Button type="submit" className="w-full" size="lg" disabled={loading || code.length !== 6 || !password}>
              {loading ? (
                <><Loader2 className="ml-2 h-4 w-4 animate-spin" /> جاري التحقق...</>
              ) : (
                "تفعيل الحساب"
              )}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={resendCooldown > 0 || busy}
              onClick={() => triggerResend(false)}
            >
              {busy ? (
                <><Loader2 className="ml-2 h-4 w-4 animate-spin" /> جاري الإرسال...</>
              ) : resendCooldown > 0 ? (
                `إعادة الإرسال متاحة بعد ${resendCooldown} ثانية`
              ) : (
                <><Send className="ml-2 h-4 w-4" /> إعادة إرسال الرمز</>
              )}
            </Button>
            <Button
              type="button"
              variant="link"
              className="w-full"
              onClick={() => navigate("/auth")}
            >
              العودة إلى تسجيل الدخول
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
};

export default VerifyEmail;