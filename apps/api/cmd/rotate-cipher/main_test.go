package main

import (
	"encoding/base64"
	"strings"
	"testing"

	"github.com/suncrestlabs/nester/apps/api/internal/crypto"
)

func testKey(b byte) string {
	return base64.StdEncoding.EncodeToString([]byte(strings.Repeat(string(rune(b)), 32)))
}

func TestReencryptMovesCiphertextToTargetVersion(t *testing.T) {
	keys := map[string]string{"v1": testKey('a'), "v2": testKey('b')}

	oldCipher, err := crypto.NewAccountCipherWithKeys("v1", keys, testKey('f'))
	if err != nil {
		t.Fatal(err)
	}
	sealed, err := oldCipher.Encrypt("whsec_rotation_test")
	if err != nil {
		t.Fatal(err)
	}

	rotator, err := crypto.NewAccountCipherWithKeys("v2", keys, testKey('f'))
	if err != nil {
		t.Fatal(err)
	}
	rotated, err := reencrypt(rotator, sealed.Ciphertext, "v1", "v2")
	if err != nil {
		t.Fatal(err)
	}
	if rotated.KeyVersion != "v2" {
		t.Fatalf("key version = %q, want v2", rotated.KeyVersion)
	}

	// The v1 key alone must no longer open the rotated ciphertext.
	v1Only, err := crypto.NewAccountCipherWithKeys("v1", map[string]string{"v1": keys["v1"]}, testKey('f'))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := v1Only.Decrypt(rotated); err == nil {
		t.Fatal("v1-only cipher decrypted a v2 envelope")
	}

	got, err := rotator.Decrypt(rotated)
	if err != nil {
		t.Fatal(err)
	}
	if got != "whsec_rotation_test" {
		t.Fatalf("plaintext = %q", got)
	}
}

func TestReencryptRejectsWrongSourceVersion(t *testing.T) {
	keys := map[string]string{"v1": testKey('a'), "v2": testKey('b')}
	rotator, err := crypto.NewAccountCipherWithKeys("v2", keys, testKey('f'))
	if err != nil {
		t.Fatal(err)
	}
	sealed, err := rotator.Encrypt("secret")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := reencrypt(rotator, sealed.Ciphertext, "v1", "v2"); err == nil {
		t.Fatal("expected decrypt failure when the row's recorded version is wrong")
	}
}
