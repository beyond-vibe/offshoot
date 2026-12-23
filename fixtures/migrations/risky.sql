UPDATE events SET payload = payload || '{"region":"us"}'::jsonb WHERE id % 100 = 0
