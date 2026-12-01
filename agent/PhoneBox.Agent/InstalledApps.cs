using System.Diagnostics;
using System.Text.Json;

namespace PhoneBox.Agent;

/// <summary>
/// The settings page's "Add an app" picker (Windows): the Start menu's apps, and the helper script that makes a
/// shortcut open its app on one tap and minimize it on the next. Local settings API only, never offered over Wi-Fi.
/// </summary>
public static class InstalledApps
{
    public sealed record Entry(string Name, string Id);

    private static List<Entry>? cache;
    private static DateTime cachedAt;
    private static readonly SemaphoreSlim Gate = new(1, 1);

    public static async Task<List<Entry>> ListAsync(CancellationToken ct)
    {
        if (!OperatingSystem.IsWindows()) return [];
        await Gate.WaitAsync(ct);
        try
        {
            if (cache is not null && DateTime.UtcNow - cachedAt < TimeSpan.FromMinutes(2)) return cache;
            var psi = new ProcessStartInfo("powershell.exe",
                "-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \"[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress\"")
            {
                RedirectStandardOutput = true,
                UseShellExecute = false,
                CreateNoWindow = true,
                StandardOutputEncoding = System.Text.Encoding.UTF8,
            };
            using var p = Process.Start(psi);
            if (p is null) return [];
            var json = await p.StandardOutput.ReadToEndAsync(ct);
            await p.WaitForExitAsync(ct);
            var list = new List<Entry>();
            if (!string.IsNullOrWhiteSpace(json))
            {
                using var doc = JsonDocument.Parse(json);
                var items = doc.RootElement.ValueKind == JsonValueKind.Array ? doc.RootElement.EnumerateArray().ToArray() : [doc.RootElement];
                foreach (var e in items)
                {
                    var name = e.TryGetProperty("Name", out var n) ? n.GetString() : null;
                    var id = e.TryGetProperty("AppID", out var a) ? a.GetString() : null;
                    if (!string.IsNullOrWhiteSpace(name) && !string.IsNullOrWhiteSpace(id)) list.Add(new Entry(name!, id!));
                }
            }
            cache = list.OrderBy(e => e.Name, StringComparer.CurrentCultureIgnoreCase).ToList();
            cachedAt = DateTime.UtcNow;
            return cache;
        }
        catch (Exception) when (!ct.IsCancellationRequested) { return []; }
        finally { Gate.Release(); }
    }

    /// <summary>Writes toggle-app.ps1 next to the config and returns its path (rewritten each time, so updates reach it).</summary>
    public static string? EnsureToggleScript(string configDir)
    {
        if (!OperatingSystem.IsWindows()) return null;
        try
        {
            using var src = AppPaths.Resource("toggle-app.ps1");
            if (src is null) return null;
            var dir = Path.Combine(configDir, "scripts");
            Directory.CreateDirectory(dir);
            var path = Path.Combine(dir, "toggle-app.ps1");
            using (var dst = File.Create(path)) src.CopyTo(dst);
            return path;
        }
        catch (Exception) { return null; }
    }
}
