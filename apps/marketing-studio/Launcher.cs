using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows.Forms;

internal static class BrandStudioLauncher
{
    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        try
        {
            string root = AppDomain.CurrentDomain.BaseDirectory;
            string appDir = Path.Combine(root, "apps", "marketing-studio");
            string script = Path.Combine(appDir, "server.js");
            if (!File.Exists(script)) throw new Exception("应用文件不完整，请保留整个文件夹后再启动。");
            string node = FindNode();
            if (node == null) throw new Exception("请先安装 Node.js 22.13 或更新版本：https://nodejs.org/");
            ProcessStartInfo info = new ProcessStartInfo(node, "\"" + script + "\"");
            info.WorkingDirectory = appDir;
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.RedirectStandardError = true;
            info.RedirectStandardOutput = true;
            info.StandardErrorEncoding = Encoding.UTF8;
            StringBuilder errors = new StringBuilder();
            using (Process process = new Process())
            {
                process.StartInfo = info;
                process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) { if (e.Data != null) { lock (errors) { errors.AppendLine(e.Data); } } };
                process.OutputDataReceived += delegate { };
                process.Start();
                process.BeginErrorReadLine();
                process.BeginOutputReadLine();
                process.WaitForExit();
                if (process.ExitCode != 0) throw new Exception(errors.Length > 0 ? errors.ToString() : "应用未能启动，请运行 start.cmd 查看详情。");
            }
        }
        catch (Exception e) { MessageBox.Show(e.Message, "6mang 营销物料工作室", MessageBoxButtons.OK, MessageBoxIcon.Information); }
    }
    private static string FindNode()
    {
        string[] candidates = {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "nodejs", "node.exe")
        };
        foreach (string candidate in candidates) if (File.Exists(candidate)) return candidate;
        foreach (string directory in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
        {
            try { string candidate = Path.Combine(directory.Trim('"'), "node.exe"); if (File.Exists(candidate)) return candidate; } catch { }
        }
        return null;
    }
}
