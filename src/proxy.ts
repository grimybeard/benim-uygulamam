import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

const MIN_PASSWORD_LENGTH = 20;
const BASIC_AUTH_USERNAME = "kelime";

function configuredPassword() {
  return process.env.APP_ACCESS_PASSWORD ?? "";
}

function isConfigured() {
  return configuredPassword().length >= MIN_PASSWORD_LENGTH;
}

function safeStringEqual(candidate: string, expected: string) {
  const candidateBytes = Buffer.from(candidate, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return (
    candidateBytes.length === expectedBytes.length &&
    timingSafeEqual(candidateBytes, expectedBytes)
  );
}

function isAuthorized(request: NextRequest) {
  const password = configuredPassword();
  if (password.length < MIN_PASSWORD_LENGTH) return false;

  const authorization = request.headers.get("authorization") ?? "";
  const bearer = /^Bearer\s+(.+)$/i.exec(authorization);
  if (bearer) return safeStringEqual(bearer[1], password);

  const basic = /^Basic\s+([A-Za-z0-9+/]+={0,2})$/i.exec(authorization);
  if (!basic) return false;

  let decoded = "";
  try {
    decoded = Buffer.from(basic[1], "base64").toString("utf8");
  } catch {
    return false;
  }

  const separator = decoded.indexOf(":");
  if (separator < 0) return false;
  const username = decoded.slice(0, separator);
  const suppliedPassword = decoded.slice(separator + 1);

  return (
    username === BASIC_AUTH_USERNAME &&
    safeStringEqual(suppliedPassword, password)
  );
}

export function proxy(request: NextRequest) {
  const isApiRequest = request.nextUrl.pathname === "/api" || request.nextUrl.pathname.startsWith("/api/");

  if (!isConfigured()) {
    const message =
      "Private access is not configured. Set APP_ACCESS_PASSWORD in the Vercel project environment variables.";
    return isApiRequest
      ? NextResponse.json(
          { error: message },
          { status: 503, headers: { "Cache-Control": "no-store" } },
        )
      : new NextResponse(message, {
          status: 503,
          headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
        });
  }

  if (isAuthorized(request)) {
    const response = NextResponse.next();
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }

  const headers = {
    "WWW-Authenticate": 'Basic realm="Kelime Avcisi Bot", charset="UTF-8"',
    "Cache-Control": "no-store",
  };

  return isApiRequest
    ? NextResponse.json(
        { error: "Erişim anahtarı gerekli." },
        { status: 401, headers },
      )
    : new NextResponse("Bu uygulama özel erişim anahtarı gerektiriyor.", {
        status: 401,
        headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" },
      });
}
