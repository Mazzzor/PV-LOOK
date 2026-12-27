// Pot 看图便携版启动器（由 scripts/build-portable.js 自动生成常量并用 csc 编译为单文件 exe）
// 首次运行：把内嵌的程序包解压到 %LOCALAPPDATA%\PotImageViewer\app\<版本>-<包哈希>\，之后直接启动，不再重复解压。
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Windows.Forms;

class Program
{
    const string Version = "__VERSION__";
    const string PayloadHash = "__PAYLOAD_HASH__";
    const string AppExeName = "__APP_EXE_NAME__";
    const string PayloadResource = "PotPayload.zip";

    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            string baseDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PotImageViewer", "app");
            string dirName = Version + "-" + PayloadHash.Substring(0, 8);
            string targetDir = Path.Combine(baseDir, dirName);
            string marker = Path.Combine(targetDir, ".ready");
            string exePath = Path.Combine(targetDir, AppExeName);
            if (!(File.Exists(marker) && File.ReadAllText(marker).Trim() == PayloadHash && File.Exists(exePath)))
            {
                ExtractPayload(baseDir, targetDir, marker);
            }
            CleanupOld(baseDir, dirName);

            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < args.Length; i++)
            {
                if (i > 0) sb.Append(' ');
                sb.Append(QuoteArg(args[i]));
            }
            string self = Assembly.GetExecutingAssembly().Location;
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = exePath;
            psi.Arguments = sb.ToString();
            psi.WorkingDirectory = targetDir;
            psi.UseShellExecute = false;
            psi.EnvironmentVariables["PORTABLE_EXECUTABLE_DIR"] = Path.GetDirectoryName(self);
            psi.EnvironmentVariables["PORTABLE_EXECUTABLE_FILE"] = self;
            Process.Start(psi);
            return 0;
        }
        catch (Exception ex)
        {
            try
            {
                MessageBox.Show("启动 Pot 看图 失败：\r\n" + ex.Message, "Pot 看图", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            catch (Exception) { }
            return 1;
        }
    }

    static string QuoteArg(string a)
    {
        if (a.Length > 0 && a.IndexOfAny(new char[] { ' ', '\t', '"' }) < 0) return a;
        StringBuilder sb = new StringBuilder("\"");
        int backslashes = 0;
        for (int i = 0; i < a.Length; i++)
        {
            char c = a[i];
            if (c == '\\') { backslashes++; continue; }
            if (c == '"')
            {
                sb.Append('\\', backslashes * 2 + 1);
                sb.Append('"');
                backslashes = 0;
                continue;
            }
            if (backslashes > 0) { sb.Append('\\', backslashes); backslashes = 0; }
            sb.Append(c);
        }
        if (backslashes > 0) sb.Append('\\', backslashes * 2);
        sb.Append('"');
        return sb.ToString();
    }

    static void ExtractPayload(string baseDir, string targetDir, string marker)
    {
        Directory.CreateDirectory(baseDir);
        string tmpDir = targetDir + ".tmp-" + Process.GetCurrentProcess().Id;
        if (Directory.Exists(tmpDir)) Directory.Delete(tmpDir, true);
        Directory.CreateDirectory(tmpDir);
        using (Stream res = Assembly.GetExecutingAssembly().GetManifestResourceStream(PayloadResource))
        {
            if (res == null) throw new Exception("找不到内嵌的程序包数据");
            using (ZipArchive zip = new ZipArchive(res, ZipArchiveMode.Read))
            {
                foreach (ZipArchiveEntry entry in zip.Entries)
                {
                    string rel = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
                    if (rel.Length == 0) continue;
                    if (entry.Name.Length == 0 || rel.EndsWith("" + Path.DirectorySeparatorChar))
                    {
                        Directory.CreateDirectory(Path.Combine(tmpDir, rel));
                        continue;
                    }
                    string dest = Path.Combine(tmpDir, rel);
                    string parent = Path.GetDirectoryName(dest);
                    if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
                    using (Stream src = entry.Open())
                    using (FileStream fs = new FileStream(dest, FileMode.Create, FileAccess.Write, FileShare.None, 1048576))
                    {
                        src.CopyTo(fs, 1048576);
                    }
                }
            }
        }
        File.WriteAllText(Path.Combine(tmpDir, ".ready"), PayloadHash, Encoding.ASCII);
        if (Directory.Exists(targetDir))
        {
            if (File.Exists(marker))
            {
                try { Directory.Delete(tmpDir, true); } catch (Exception) { }
                return;
            }
            Directory.Delete(targetDir, true);
        }
        try
        {
            Directory.Move(tmpDir, targetDir);
        }
        catch (IOException)
        {
            if (!File.Exists(marker)) throw;
            try { Directory.Delete(tmpDir, true); } catch (Exception) { }
        }
    }

    static void CleanupOld(string baseDir, string keepDirName)
    {
        try
        {
            foreach (string d in Directory.GetDirectories(baseDir))
            {
                string name = Path.GetFileName(d);
                if (name == keepDirName) continue;
                try { Directory.Delete(d, true); } catch (Exception) { }
            }
        }
        catch (Exception) { }
    }
}
