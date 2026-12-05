namespace WebApi;

public static class LogText
{
    // Visitor-supplied text with line breaks removed, so it can't fake extra log lines
    public static string Clean(string value) =>
        value.Replace("\r", "").Replace("\n", "");
}
