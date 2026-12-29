-- Run privately in the dedicated D1 console after independently verifying the
-- operator and the displayed code. This will never replace an active binding.
INSERT INTO binding(singleton,group_id,actor,generation)
SELECT 1,group_id,actor,lower(hex(randomblob(16))) FROM pair_requests
WHERE code='REPLACE_WITH_VERIFIED_CODE' AND expires>unixepoch()*1000
ON CONFLICT(singleton) DO NOTHING RETURNING 'approved' AS result;
