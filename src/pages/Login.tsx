import { useState } from "react";
import { Link, useNavigate, useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useSessionTracker } from "@/hooks/useSessionTracker";
import { useSimpleRateLimit } from "@/hooks/useSimpleRateLimit";
import { Eye, EyeOff, AlertCircle } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { isOwnerEmail } from "@/components/ugc/owner-access";

interface LocationState {
  from?: { pathname: string };
}

const REMEMBER_ME_KEY = "ugc_remember_me";

const Login = () => {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const { createSession } = useSessionTracker();
  const { isLocked, lockMessage, checkRateLimit, recordFailedAttempt, recordSuccess } = useSimpleRateLimit();

  // Get the redirect path from location state, default to /create
  const from = (location.state as LocationState)?.from?.pathname || "/create";

  const handleEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!isOwnerEmail(email)) {
      toast({
        title: "Private studio",
        description: "Sign-in is restricted to the account owner.",
        variant: "destructive",
      });
      return;
    }
    
    // Check rate limit before attempting login
    if (!checkRateLimit(email)) {
      return;
    }
    
    setLoading(true);

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (error) {
        // Record failed attempt
        const result = recordFailedAttempt(email);
        
        let description = error.message || "Invalid email or password.";
        if (result.remaining > 0 && result.remaining <= 3) {
          description += ` ${result.remaining} attempt${result.remaining > 1 ? 's' : ''} remaining.`;
        }
        
        toast({
          title: "Login failed",
          description,
          variant: "destructive",
        });
        return;
      }

      // Record successful login
      recordSuccess(email);

      // Track the session
      if (data.user) {
        await createSession(data.user.id);
      }

      // Store remember me preference
      if (rememberMe) {
        localStorage.setItem(REMEMBER_ME_KEY, "true");
      } else {
        localStorage.removeItem(REMEMBER_ME_KEY);
      }

      toast({
        title: "Welcome back!",
        description: "You've successfully logged in.",
      });
      navigate(from, { replace: true });
    } catch (error: any) {
      toast({
        title: "Login failed",
        description: "An unexpected error occurred. Please try again.",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 sm:px-6 bg-background py-20 sm:py-0">
      <div className="w-full max-w-md">
        <div className="text-center mb-8 sm:mb-12">
          <Link to="/" className="inline-flex items-center justify-center mb-6 sm:mb-8">
            <div className="w-10 h-10 sm:w-12 sm:h-12">
              <svg viewBox="0 0 24 24" fill="currentColor" className="text-foreground">
                <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/>
              </svg>
            </div>
          </Link>
          <h1 className="text-[2rem] sm:text-[2.5rem] font-tight font-semibold mb-2">Welcome to UGC Ads Studio</h1>
        </div>

        {isLocked && lockMessage && (
          <Alert variant="destructive" className="mb-6">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{lockMessage}</AlertDescription>
          </Alert>
        )}

        <form onSubmit={handleEmailLogin} className="space-y-4 mb-6">
          <div>
            <Label htmlFor="email" className="sr-only">E-mail</Label>
            <Input
              id="email"
              type="email"
              placeholder="E-mail"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              className="bg-card border-0 h-14 text-base rounded-xl"
            />
          </div>

          <div className="relative">
            <Label htmlFor="password" className="sr-only">Password</Label>
            <Input
              id="password"
              type={showPassword ? "text" : "password"}
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              className="bg-card border-0 h-14 text-base rounded-xl pr-12"
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              className="absolute right-4 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
            </button>
          </div>

          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <Checkbox
                id="remember-me"
                checked={rememberMe}
                onCheckedChange={(checked) => setRememberMe(checked as boolean)}
              />
              <Label 
                htmlFor="remember-me" 
                className="text-sm text-muted-foreground cursor-pointer select-none"
              >
                Remember me
              </Label>
            </div>
            <Link to="/forgot-password" className="text-sm text-muted-foreground hover:text-foreground">
              Forgot password?
            </Link>
          </div>

          <Button
            type="submit"
            disabled={loading || isLocked}
            className="w-full h-14 rounded-xl bg-foreground text-background hover:bg-foreground/90 font-medium text-base"
          >
            {loading ? "Signing in..." : "Sign in with e-mail"}
          </Button>
        </form>

        <p className="mt-8 text-center text-sm text-muted-foreground">
          Private studio · New account registration is disabled.
        </p>
      </div>
    </div>
  );
};

export default Login;

