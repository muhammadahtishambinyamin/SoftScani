import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const BUCKET = "ephemeral-print-jobs";
const SIGNED_URL_TTL_SECONDS = 60;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return Response.json(
      { error: "Method not allowed" },
      { status: 405, headers: corsHeaders },
    );
  }

  try {
    const body = await req.json();
    const shopId = body?.shop_id;
    const secret = body?.secret;
    const filePath = body?.file_path ?? body?.path;

    if (!shopId || !secret || !filePath) {
      return Response.json(
        { error: "Missing required fields: shop_id, secret, file_path" },
        { status: 400, headers: corsHeaders },
      );
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!supabaseUrl || !serviceRoleKey) {
      return Response.json(
        { error: "Server configuration error" },
        { status: 500, headers: corsHeaders },
      );
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false },
    });

    const { data: isValid, error: verifyError } = await supabase.rpc(
      "pr_verify_agent_secret",
      {
        shop_id: shopId,
        secret,
      },
    );

    if (verifyError) {
      return Response.json(
        { error: "Secret verification failed", details: verifyError.message },
        { status: 500, headers: corsHeaders },
      );
    }

    if (!isValid) {
      return Response.json(
        { error: "Unauthorized: invalid shop_id or secret" },
        { status: 401, headers: corsHeaders },
      );
    }

    const { data: signedData, error: signError } = await supabase.storage
      .from(BUCKET)
      .createSignedUrl(filePath, SIGNED_URL_TTL_SECONDS);

    if (signError || !signedData?.signedUrl) {
      return Response.json(
        {
          error: "Failed to create signed URL",
          details: signError?.message ?? "Unknown error",
        },
        { status: 500, headers: corsHeaders },
      );
    }

    return Response.json(
      {
        signedUrl: signedData.signedUrl,
        expiresIn: SIGNED_URL_TTL_SECONDS,
      },
      { status: 200, headers: corsHeaders },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid request";
    return Response.json(
      { error: message },
      { status: 400, headers: corsHeaders },
    );
  }
});
