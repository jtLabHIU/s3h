param([Parameter(Mandatory = $true)][string]$Path)

$signature = Get-AuthenticodeSignature -LiteralPath $Path
if ($signature.Status -ne 'Valid' -or
    $null -eq $signature.SignerCertificate -or
    $signature.SignerCertificate.GetNameInfo(
        [System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false
    ) -ne 'Akeo Consulting') {
    Write-Error "Zadig signature is invalid or not signed by Akeo Consulting: $($signature.Status)"
    exit 1
}
