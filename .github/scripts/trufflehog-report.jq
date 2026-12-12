# The summary consumes only these two values. Raw, Redacted and metadata can contain credentials.
if type == "object" and (.DetectorName | type == "string") and (.Verified | type == "boolean") then
  {DetectorName, Verified}
else
  error("E_TRUFFLEHOG_REPORT")
end
