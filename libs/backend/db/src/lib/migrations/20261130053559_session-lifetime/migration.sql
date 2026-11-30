-- Keep the session lifetime absolute and preserve revocation tombstones.
CREATE OR REPLACE FUNCTION auth_session_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.expire := LEAST(NEW.expire, NEW.created_at + interval '30 days');
    IF NEW.revoked_at IS NOT NULL THEN
      NEW.sess := '{}'::jsonb;
      NEW.expire := to_timestamp(0);
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.revoked_at IS NOT NULL THEN
    RETURN OLD;
  END IF;
  IF OLD.expire <= now() OR NEW.revoked_at IS NOT NULL THEN
    NEW.revoked_at := COALESCE(NEW.revoked_at, now());
    NEW.sess := '{}'::jsonb;
    NEW.expire := to_timestamp(0);
  ELSE
    NEW.expire := LEAST(NEW.expire, OLD.created_at + interval '30 days');
  END IF;
  RETURN NEW;
END;
$$;
